import React, { useEffect, useState, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { collection, query, where, onSnapshot, doc } from 'firebase/firestore';
import {
  db,
  Campaign,
  DEFAULT_CAMPAIGN,
  createRaffleOrderAtomic,
  handleFirestoreError,
  OperationType
} from '../services/firebaseConfig';
import { Ticket as TicketIcon, Sparkles, ShieldCheck, Loader2, Zap, Calendar, Music, TrendingUp, AlertCircle, CheckCircle2, Share2, MessageCircle, Copy, Check, X, CreditCard, Minus, Plus } from 'lucide-react';
import { formatCurrency, formatPhone, formatTicketNumber, generateRaffleTickets, calculateProgress, formatCpf, cleanCpf, validateEmail, validateCpf, calculateTicketPricing, BASE_TICKET_PRICE, BULK_TICKET_PRICE, BULK_DISCOUNT_MIN_EXCLUSIVE, DRAW_ANNOUNCEMENT_THRESHOLD_PERCENT } from '../utils/raffle';
import TicketGrid from '../components/TicketGrid';
import { useToast } from '../components/Toast';
import MercadoPagoBricksCheckout, { BricksOrderInfo } from '../components/MercadoPagoBricksCheckout';

export default function Home() {
  const navigate = useNavigate();
  const toast = useToast();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [ticketsCount, setTicketsCount] = useState<number>(1);
  const [manualSelectedNumbers, setManualSelectedNumbers] = useState<number[]>([]);
  const [buyerName, setBuyerName] = useState<string>('');
  const [buyerPhone, setBuyerPhone] = useState<string>('');
  const [buyerCpf, setBuyerCpf] = useState<string>('');
  const [buyerEmail, setBuyerEmail] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>('');
  
  // Mercado Pago Checkout Bricks Modal state
  const [isCheckoutModalOpen, setIsCheckoutModalOpen] = useState<boolean>(false);
  const [checkoutOrder, setCheckoutOrder] = useState<BricksOrderInfo | null>(null);

  // Share modal & copy state
  const [isShareModalOpen, setIsShareModalOpen] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  
  // Real-time sets for occupied and paid numbers
  const [unavailableNumbers, setUnavailableNumbers] = useState<Set<number>>(new Set());
  const [paidNumbersCount, setPaidNumbersCount] = useState<number>(0);

  // Listen to the single active campaign
  useEffect(() => {
    const q = query(collection(db, 'campaigns'), where('status', '==', 'active'));
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const list: Campaign[] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Campaign, 'id'>) }));
        if (list.length > 0) {
          setCampaign(list[0]);
        } else {
          setCampaign(DEFAULT_CAMPAIGN);
        }
        setLoading(false);
      },
      (err) => {
        console.error('Erro ao carregar campanha no Firestore:', err);
        setCampaign(DEFAULT_CAMPAIGN);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, []);

  // Listen to public non-PII tickets in real-time so reserved/paid numbers are NEVER available again
  useEffect(() => {
    if (!campaign) return;

    const qTickets = query(
      collection(db, 'tickets'),
      where('status', 'in', ['reserved', 'paid'])
    );

    const unsubTickets = onSnapshot(
      qTickets,
      (snap) => {
        const taken = new Set<number>();
        let paidCount = 0;

        snap.docs.forEach((docSnap) => {
          const data = docSnap.data();
          if (data && data.campaign_id === campaign.id && typeof data.number === 'number') {
            if (data.status === 'paid' || data.status === 'reserved') {
              taken.add(data.number);
            }
            if (data.status === 'paid') {
              paidCount++;
            }
          }
        });

        setUnavailableNumbers(taken);
        setPaidNumbersCount(paidCount);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'tickets');
      }
    );

    return () => {
      unsubTickets();
    };
  }, [campaign?.id]);

  const totalTickets = campaign?.total_tickets || 1000;
  const pricePerTicket = Number(campaign?.price_per_ticket || BASE_TICKET_PRICE);
  const bulkPricePerTicket = Number(campaign?.bulk_price_per_ticket ?? BULK_TICKET_PRICE);
  const bulkMinExclusive = Number(campaign?.bulk_min_exclusive ?? BULK_DISCOUNT_MIN_EXCLUSIVE);

  // Progress of funds and remaining numbers
  const soldCount = Math.max(paidNumbersCount, unavailableNumbers.size);
  const progress = useMemo(() => {
    return calculateProgress(soldCount, totalTickets, pricePerTicket);
  }, [soldCount, totalTickets, pricePerTicket]);

  const remainingAvailable = Math.max(0, totalTickets - unavailableNumbers.size);
  const isSoldOut = remainingAvailable === 0;

  // Share functionality
  const shareUrl = typeof window !== 'undefined' ? window.location.href : '';
  const shareTitle = campaign?.title || 'Show Completo do Grupo Part Negra - Rifa Oficial';
  const shareMessage = `*${shareTitle}!* 🎶\nQue tal ter um show completo do Grupo Part Negra para seu evento ou confraternização por apenas R$ ${formatCurrency(pricePerTicket)} por número (e acima de ${bulkMinExclusive} números sai por R$ ${formatCurrency(bulkPricePerTicket)} cada)!\n\nGaranta já o seu número da sorte antes que acabe:\n${shareUrl}`;

  const handleShareNativeOrModal = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareMessage,
          url: shareUrl,
        });
        toast.success('Rifa compartilhada com sucesso!', 'Compartilhado');
        return;
      } catch (e: any) {
        if (e.name !== 'AbortError') {
          setIsShareModalOpen(true);
        }
        return;
      }
    }
    setIsShareModalOpen(true);
  };

  const fallbackCopyText = (text: string) => {
    try {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-999999px';
      textArea.style.top = '-999999px';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      document.execCommand('copy');
      textArea.remove();
      setCopiedLink(true);
      toast.success('Link da rifa copiado com sucesso! Compartilhe com amigos e grupos.', 'Link Copiado');
      setTimeout(() => setCopiedLink(false), 2500);
    } catch (err) {
      toast.info('Copie o link da barra de endereço.', 'Link da Rifa');
    }
  };

  const handleCopyShareLink = () => {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(shareUrl)
        .then(() => {
          setCopiedLink(true);
          toast.success('Link da rifa copiado com sucesso! Compartilhe com amigos e grupos.', 'Link Copiado');
          setTimeout(() => setCopiedLink(false), 2500);
        })
        .catch(() => {
          fallbackCopyText(shareUrl);
        });
    } else {
      fallbackCopyText(shareUrl);
    }
  };

  const handleWhatsAppShare = () => {
    const whatsappUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareMessage)}`;
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
    toast.info('Abrindo WhatsApp para compartilhar a rifa...', 'WhatsApp');
  };

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setBuyerPhone(formatPhone(e.target.value));
  };

  const handleCpfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setBuyerCpf(formatCpf(e.target.value));
  };

  // Real-time listener para atualizar o status do pedido ativo caso aprovado
  useEffect(() => {
    if (!checkoutOrder?.id) return;
    const path = `orders/${checkoutOrder.id}`;
    const unsub = onSnapshot(
      doc(db, 'orders', checkoutOrder.id),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data.status === 'paid') {
            setCheckoutOrder((prev) => (prev ? { ...prev, status: 'paid' } : null));
          }
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, path);
      }
    );
    return () => unsub();
  }, [checkoutOrder?.id]);

  const handleCloseCheckoutModal = () => {
    setIsCheckoutModalOpen(false);
    setCheckoutOrder(null);
  };

  const handleModalViewReceipt = () => {
    if (checkoutOrder?.id) {
      const targetId = checkoutOrder.id;
      handleCloseCheckoutModal();
      navigate(`/comprovante/${targetId}`);
    }
  };

  const handleToggleNumber = (num: number) => {
    if (unavailableNumbers.has(num)) return;

    const isCurrentlySelected = manualSelectedNumbers.includes(num);
    if (isCurrentlySelected) {
      const next = manualSelectedNumbers.filter(n => n !== num);
      setManualSelectedNumbers(next);
      setTicketsCount(next.length > 0 ? next.length : 1);
      toast.info(`Número #${formatTicketNumber(num)} removido da seleção.`, 'Número Removido');
    } else {
      const next = [...manualSelectedNumbers, num].sort((a, b) => a - b);
      setManualSelectedNumbers(next);
      setTicketsCount(next.length);
      toast.success(`Número #${formatTicketNumber(num)} selecionado! (${next.length} selecionado(s))`, 'Número Selecionado');
    }
  };

  const handleQuickQty = (qty: number) => {
    const capped = Math.min(qty, remainingAvailable);
    if (capped <= 0) return;
    const picked = generateRaffleTickets(capped, totalTickets, unavailableNumbers);
    setManualSelectedNumbers(picked);
    setTicketsCount(picked.length);
    const quickPricing = calculateTicketPricing(picked.length, pricePerTicket, bulkPricePerTicket, bulkMinExclusive);
    toast.success(
      `${picked.length} número(s) selecionado(s) na grade! Total: R$ ${formatCurrency(quickPricing.total)}${quickPricing.hasBulkDiscount ? ` (R$ ${formatCurrency(quickPricing.unitPrice)} cada)` : ''}`,
      'Seleção Automática'
    );
  };

  const handleStepQty = (delta: number) => {
    const current = manualSelectedNumbers.length > 0 ? manualSelectedNumbers.length : ticketsCount;
    const nextQty = Math.max(1, Math.min(remainingAvailable, current + delta));
    if (nextQty === current) return;

    if (manualSelectedNumbers.length > 0) {
      if (delta > 0) {
        const excluded = new Set<number>([...unavailableNumbers, ...manualSelectedNumbers]);
        const added = generateRaffleTickets(nextQty - manualSelectedNumbers.length, totalTickets, excluded);
        const updated = [...manualSelectedNumbers, ...added].sort((a, b) => a - b);
        setManualSelectedNumbers(updated);
        setTicketsCount(updated.length);
      } else {
        const updated = manualSelectedNumbers.slice(0, nextQty);
        setManualSelectedNumbers(updated);
        setTicketsCount(updated.length);
      }
    } else {
      setTicketsCount(nextQty);
    }
  };

  const handleRandomize = () => {
    const qty = manualSelectedNumbers.length > 0 ? manualSelectedNumbers.length : Math.max(1, ticketsCount);
    const capped = Math.min(qty, remainingAvailable);
    if (capped <= 0) return;
    const picked = generateRaffleTickets(capped, totalTickets, unavailableNumbers);
    setManualSelectedNumbers(picked);
    setTicketsCount(picked.length);
    toast.success(`${picked.length} novo(s) número(s) da sorte sorteado(s) na grade!`, 'Números Sorteados');
  };

  const handleClearSelection = () => {
    setManualSelectedNumbers([]);
    setTicketsCount(1);
    toast.info('Seleção de números foi limpa.', 'Seleção Limpa');
  };

  const effectiveCount = manualSelectedNumbers.length > 0 
    ? manualSelectedNumbers.length 
    : Math.min(ticketsCount, remainingAvailable);

  const pricing = useMemo(() => {
    return calculateTicketPricing(effectiveCount, pricePerTicket, bulkPricePerTicket, bulkMinExclusive);
  }, [effectiveCount, pricePerTicket, bulkPricePerTicket, bulkMinExclusive]);

  const totalAmount = campaign ? pricing.total : 0;

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');

    if (isSoldOut) {
      setErrorMessage('Esta rifa já atingiu 100% dos números e está encerrada!');
      return;
    }

    if (!campaign || effectiveCount <= 0) {
      setErrorMessage('Selecione pelo menos 1 número para participar.');
      return;
    }

    if (buyerName.trim().length < 3) {
      setErrorMessage('Por favor, informe seu nome completo (mínimo 3 letras).');
      return;
    }

    const cleanPhoneDigits = buyerPhone.replace(/\D/g, '');
    if (cleanPhoneDigits.length < 10) {
      setErrorMessage('Por favor, informe um WhatsApp válido com DDD.');
      return;
    }

    const cleanCpfDigits = cleanCpf(buyerCpf);
    if (cleanCpfDigits.length !== 11 || !validateCpf(cleanCpfDigits)) {
      setErrorMessage('Por favor, informe um CPF válido (11 dígitos).');
      return;
    }

    if (!validateEmail(buyerEmail)) {
      setErrorMessage('Por favor, informe um e-mail válido para identificação da transação Pix.');
      return;
    }

    setSubmitting(true);
    try {
      let selectedNumbers: number[] = [];

      if (manualSelectedNumbers.length > 0) {
        // Validate none is taken
        const conflict = manualSelectedNumbers.find(n => unavailableNumbers.has(n));
        if (conflict) {
          setErrorMessage(`O número ${conflict} acabou de ser escolhido por outro participante. Por favor, escolha outro número.`);
          setSubmitting(false);
          return;
        }
        selectedNumbers = [...manualSelectedNumbers];
      } else {
        // Sorteio aleatório evitando rigidamente os números indisponíveis
        selectedNumbers = generateRaffleTickets(
          effectiveCount,
          totalTickets,
          unavailableNumbers
        );
      }

      if (selectedNumbers.length === 0) {
        setErrorMessage('Não há números suficientes disponíveis nesta rifa.');
        setSubmitting(false);
        return;
      }

      const finalPricing = calculateTicketPricing(
        selectedNumbers.length,
        pricePerTicket,
        bulkPricePerTicket,
        bulkMinExclusive
      );

      // 1. Registra pedido, reserva atômica dos números e dados privados no Firebase Firestore
      const { orderId } = await createRaffleOrderAtomic({
        campaignId: campaign.id,
        buyerName: buyerName.trim(),
        buyerPhone,
        buyerCpf: cleanCpfDigits,
        buyerEmail: buyerEmail.trim(),
        selectedNumbers,
        pricePerTicket,
        bulkPricePerTicket,
        bulkMinExclusive
      });

      // 2. Abre o Checkout Transparente Mercado Pago Bricks (Pix, Cartão de Crédito e Débito)
      setCheckoutOrder({
        id: orderId,
        buyer_name: buyerName.trim(),
        buyer_phone: buyerPhone,
        buyer_cpf: cleanCpfDigits,
        buyer_email: buyerEmail.trim(),
        selected_numbers: selectedNumbers,
        total_amount: finalPricing.total,
        campaign_title: campaign.title,
        status: 'pending'
      });
      setIsCheckoutModalOpen(true);
      toast.success('Pedido reservado! Escolha Pix, Cartão de Crédito ou Débito para concluir.', 'Checkout Mercado Pago');
    } catch (err: any) {
      console.error(err);
      setErrorMessage(err?.message || 'Erro ao reservar pedido. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-emerald-500" />
      </div>
    );
  }

  return (
    <div className="w-full max-w-full lg:max-w-6xl mx-auto px-0 sm:px-4 md:px-6 sm:py-5 pb-12 sm:pb-16">
      {campaign ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 sm:gap-5 lg:gap-6 items-start">
          {/* Hero do Prêmio Único: Show Completo do Grupo Part Negra */}
          <div className="lg:col-span-5 lg:sticky lg:top-20 bg-neutral-900 border-b sm:border border-neutral-800 rounded-none sm:rounded-3xl overflow-hidden shadow-2xl relative">
            <div className="relative aspect-square sm:aspect-[4/3] lg:aspect-square w-full overflow-hidden bg-neutral-950">
              <img
                src={campaign.imageUrl || 'https://i.postimg.cc/PqCc2GLm/fundo.png'}
                alt={campaign.title}
                onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/banner_fundo.png'; }}
                className="w-full h-full object-cover object-top transition duration-300 hover:scale-[1.02]"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-neutral-900 via-transparent to-black/20 pointer-events-none" />
              
              <div className="absolute top-3 left-3 flex flex-wrap gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 px-3 py-1 rounded-full bg-neutral-950/85 backdrop-blur-md border border-emerald-500/30 flex items-center gap-1.5 shadow-lg">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                  Rifa Oficial
                </span>
              </div>

              {/* Botão de Compartilhar no topo da imagem */}
              <div className="absolute top-3 right-3 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleShareNativeOrModal}
                  className="text-[11px] font-bold text-white bg-neutral-950/85 hover:bg-neutral-900 backdrop-blur-md border border-neutral-700/60 hover:border-emerald-500/50 px-3 py-1.5 rounded-full flex items-center gap-1.5 shadow-lg transition cursor-pointer active:scale-95"
                  title="Compartilhar esta rifa"
                >
                  <Share2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Compartilhar</span>
                </button>
              </div>
            </div>

            <div className="px-4 sm:px-5 pb-5 pt-3">
              {/* Botão Prêmio Exclusivo alinhado à esquerda acima da palavra SHOW (sem fundo externo) */}
              <div className="flex justify-start mb-2.5">
                <div
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/90 border border-amber-400/90 text-amber-400 font-black text-[11px] tracking-wider uppercase shadow-md select-none transition hover:border-amber-300"
                >
                  <Music className="w-3.5 h-3.5 text-amber-400 stroke-[2.5]" />
                  <span>PRÊMIO EXCLUSIVO</span>
                </div>
              </div>

              <h1 className="text-xl sm:text-2xl font-black text-white leading-tight">
                {campaign.title}
              </h1>

              {/* Destaque Data à Escolha */}
              <div className="mt-2.5 flex items-center gap-2 text-xs font-bold text-amber-400 bg-amber-500/10 border border-amber-500/25 px-3 py-1.5 rounded-xl">
                <Calendar className="w-4 h-4 flex-shrink-0" />
                <span>Podendo escolher a data que preferir!</span>
              </div>

              {/* Frase Solicitada com Valores Promocionais */}
              <div className="mt-3.5 p-3.5 rounded-2xl bg-neutral-950 border border-neutral-800 text-xs text-neutral-300 leading-relaxed font-medium space-y-2.5">
                <p>
                  Que tal ter um show completo do <strong className="text-white">Grupo Part Negra</strong> para seu evento, sua confraternização por apenas <strong className="text-emerald-400 font-mono font-bold">R$ {formatCurrency(pricePerTicket)} por número</strong>!
                </p>
                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-neutral-800/80">
                  <div className="p-2 rounded-xl bg-neutral-900/90 border border-neutral-800 flex flex-col">
                    <span className="text-[10px] text-neutral-400 font-semibold">1 a {bulkMinExclusive} números</span>
                    <span className="text-sm font-black font-mono text-white">R$ {formatCurrency(pricePerTicket)}<span className="text-[10px] font-normal text-neutral-400"> /cada</span></span>
                  </div>
                  <div className="p-2 rounded-xl bg-emerald-950/35 border border-emerald-500/40 flex flex-col relative">
                    <span className="text-[10px] text-emerald-300 font-bold">Acima de {bulkMinExclusive} números</span>
                    <span className="text-sm font-black font-mono text-emerald-400">R$ {formatCurrency(bulkPricePerTicket)}<span className="text-[10px] font-normal text-emerald-300/80"> /cada</span></span>
                  </div>
                </div>
              </div>

              {/* Barra de Ações: Compartilhar Rifa */}
              <div className="mt-3.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleWhatsAppShare}
                  className="flex-1 py-2.5 px-3 rounded-2xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 hover:text-emerald-200 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer active:scale-[0.99] shadow-sm"
                  title="Compartilhar rifa no WhatsApp"
                >
                  <MessageCircle className="w-4 h-4 text-emerald-400 fill-emerald-400/20" />
                  <span>Compartilhar no WhatsApp</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyShareLink}
                  className="py-2.5 px-3.5 rounded-2xl bg-neutral-950 hover:bg-neutral-800 border border-neutral-800 hover:border-neutral-700 text-neutral-300 hover:text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99]"
                  title="Copiar link da rifa"
                >
                  {copiedLink ? <Check className="w-4 h-4 text-emerald-400 stroke-[3]" /> : <Copy className="w-4 h-4 text-neutral-400" />}
                  <span className="hidden sm:inline">{copiedLink ? 'Copiado!' : 'Copiar Link'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleShareNativeOrModal}
                  className="py-2.5 px-3 rounded-2xl bg-neutral-950 hover:bg-neutral-800 border border-neutral-800 hover:border-neutral-700 text-neutral-300 hover:text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99]"
                  title="Mais opções de compartilhamento"
                >
                  <Share2 className="w-4 h-4 text-emerald-400" />
                </button>
              </div>

              {/* BARRA DE PROGRESSO COM MARCAÇÃO DE 70% PARA DATA DO SORTEIO */}
              <div className="mt-4 p-4 rounded-2xl bg-neutral-950 border border-neutral-800/90 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-neutral-200 flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4 text-emerald-400" />
                    Progresso das Vendas
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-neutral-400">
                      {soldCount}/{totalTickets}
                    </span>
                    <span className="font-mono font-black text-emerald-400 text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20">
                      {progress.percent}%
                    </span>
                  </div>
                </div>

                {/* Progress Bar Track with 70% milestone marker */}
                <div className="relative pt-1">
                  <div className="w-full h-3.5 bg-neutral-900 rounded-full overflow-hidden p-0.5 border border-neutral-800 relative">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-600 via-emerald-400 to-emerald-300 rounded-full transition-all duration-700 relative shadow-lg shadow-emerald-500/30"
                      style={{ width: `${progress.percent > 0 ? Math.max(3, progress.percent) : 0}%` }}
                    >
                      {progress.percent > 0 && (
                        <div className="absolute inset-0 bg-white/20 animate-pulse rounded-full" />
                      )}
                    </div>
                    {/* 70% Milestone Divider inside track */}
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)] z-10"
                      style={{ left: `${DRAW_ANNOUNCEMENT_THRESHOLD_PERCENT}%` }}
                      title="Meta de 70%: divulgação da data do sorteio"
                    />
                  </div>

                  {/* Scale Labels */}
                  <div className="relative flex items-center justify-between text-[10px] font-mono text-neutral-500 mt-1.5">
                    <span>0%</span>
                    <span
                      className="absolute -translate-x-1/2 font-bold text-amber-400"
                      style={{ left: `${DRAW_ANNOUNCEMENT_THRESHOLD_PERCENT}%` }}
                    >
                      Meta 70%
                    </span>
                    <span>100%</span>
                  </div>
                </div>

                {/* Draw Date Announcement Rule Banner */}
                <div className={`p-2.5 rounded-xl border text-[11px] leading-snug flex items-start gap-2 ${
                  progress.drawDateUnlocked
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                }`}>
                  {progress.drawDateUnlocked ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <Calendar className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    {progress.drawDateUnlocked ? (
                      <span>
                        <strong className="text-emerald-200">Meta de 70% atingida!</strong> A data oficial do sorteio será divulgada em breve!
                      </span>
                    ) : (
                      <span>
                        Quando chegar a <strong className="text-amber-200">70% das vendas</strong> será divulgada a data oficial do sorteio!
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Seletor de Números: Automático ou Pessoalmente na Grade */}
          <div className="lg:col-span-7 bg-neutral-900 border-b sm:border border-neutral-800 rounded-none sm:rounded-3xl p-4 sm:p-6 shadow-2xl space-y-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-300 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  Escolha seus Números
                </h2>
                <span className="text-xs text-emerald-400 font-mono font-semibold">
                  {remainingAvailable} de {totalTickets} disponíveis
                </span>
              </div>
              <p className="text-xs text-neutral-400 mt-1 leading-snug">
                Selecione automaticamente pelos botões rápidos ou escolha pessoalmente na grade abaixo.
              </p>
            </div>

            {isSoldOut ? (
              <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl text-center space-y-1">
                <CheckCircle2 className="w-6 h-6 text-emerald-400 mx-auto" />
                <p className="text-xs font-bold text-white">Rifa 100% Concluída!</p>
                <p className="text-[11px] text-neutral-400">
                  Todos os {totalTickets} números foram cumpridos. Acompanhe o sorteio pela Loteria Federal!
                </p>
              </div>
            ) : (
              <div className="space-y-3.5">
                {/* 1. SELEÇÃO AUTOMÁTICA RÁPIDA */}
                <div className="p-3 bg-neutral-950 border border-neutral-800/80 rounded-2xl space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-neutral-300 flex items-center gap-1.5 text-[11px]">
                      <Zap className="w-3.5 h-3.5 text-amber-400" />
                      Seleção Rápida Automática:
                    </span>
                    <button
                      type="button"
                      onClick={handleRandomize}
                      className="text-[11px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 transition cursor-pointer font-medium"
                      title="Sortear outros números aleatórios"
                    >
                      <Sparkles className="w-3 h-3" />
                      Sortear Outros
                    </button>
                  </div>

                  {/* Quick Select Buttons: +1, +3, +6 (Promo), +10 (Promo) */}
                  <div className="grid grid-cols-4 gap-2">
                    {[1, 3, 6, 10].map((qty) => {
                      const isBulkOption = qty > bulkMinExclusive;
                      const isActive = effectiveCount === qty;
                      return (
                        <button
                          key={qty}
                          type="button"
                          disabled={remainingAvailable < qty}
                          onClick={() => handleQuickQty(qty)}
                          className={`py-2 px-1 rounded-xl font-mono transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed flex flex-col items-center justify-center ${
                            isActive
                              ? 'bg-emerald-500 text-neutral-950 shadow-md shadow-emerald-500/25 scale-[1.02]'
                              : isBulkOption
                              ? 'bg-emerald-950/30 border border-emerald-500/35 text-emerald-300 hover:border-emerald-400 hover:text-white'
                              : 'bg-neutral-900 border border-neutral-800 text-neutral-300 hover:border-neutral-700 hover:text-white'
                          }`}
                        >
                          <span className="text-xs font-black">+{qty}</span>
                          <span className={`text-[9px] font-semibold mt-0.5 ${
                            isActive
                              ? 'text-neutral-900'
                              : isBulkOption
                              ? 'text-emerald-400'
                              : 'text-neutral-500'
                          }`}>
                            R$ {isBulkOption ? formatCurrency(bulkPricePerTicket).replace(',00', '') : formatCurrency(pricePerTicket).replace(',00', '')}/un
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Controle de Quantidade (- / Qtd / +) */}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={effectiveCount <= 1}
                      onClick={() => handleStepQty(-1)}
                      aria-label="Diminuir quantidade de números"
                      className="w-10 h-10 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 flex items-center justify-center transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                    >
                      <Minus className="w-4 h-4" />
                    </button>

                    <div className="flex-1 text-center py-1.5 px-3 rounded-xl bg-neutral-900/80 border border-neutral-800">
                      <span className="text-sm font-black font-mono text-white block leading-tight">
                        {effectiveCount} {effectiveCount === 1 ? 'número' : 'números'}
                      </span>
                      <span className={`text-[10px] font-mono font-bold ${pricing.hasBulkDiscount ? 'text-emerald-400' : 'text-neutral-400'}`}>
                        R$ {formatCurrency(pricing.unitPrice)} cada {pricing.hasBulkDiscount ? '• Desconto ativo!' : '• Valor inteiro'}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={effectiveCount >= remainingAvailable}
                      onClick={() => handleStepQty(1)}
                      aria-label="Aumentar quantidade de números"
                      className="w-10 h-10 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 flex items-center justify-center transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Resumo de Números Escolhidos */}
                {manualSelectedNumbers.length > 0 && (
                  <div className="p-3 bg-emerald-950/20 border border-emerald-500/30 rounded-2xl space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-emerald-400 font-semibold flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {manualSelectedNumbers.length} número(s) selecionado(s):
                      </span>
                      <button
                        type="button"
                        onClick={handleClearSelection}
                        className="text-[10px] text-neutral-400 hover:text-red-400 transition cursor-pointer underline"
                      >
                        Limpar Seleção
                      </button>
                    </div>
                    
                    <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto pr-1">
                      {manualSelectedNumbers.map((num) => (
                        <span
                          key={num}
                          onClick={() => handleToggleNumber(num)}
                          className="px-2 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-mono text-[11px] font-bold flex items-center gap-1 cursor-pointer hover:bg-red-500/20 hover:border-red-500/40 hover:text-red-300 transition"
                          title="Clique para remover"
                        >
                          {formatTicketNumber(num)}
                          <span className="text-[9px] text-neutral-400">×</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* 2. GRADE DE NÚMEROS: TOTALMENTE ATIVA E VISÍVEL */}
                <div className="pt-1">
                  <TicketGrid
                    totalTickets={totalTickets}
                    selectedNumbers={manualSelectedNumbers}
                    unavailableNumbers={unavailableNumbers}
                    onToggleNumber={handleToggleNumber}
                    pricePerTicket={pricing.unitPrice}
                  />
                </div>
              </div>
            )}

            {/* Formulário de Identificação */}
            {!isSoldOut && (
              <form onSubmit={handleCheckout} className="space-y-3.5 pt-2">
                <div>
                  <label className="text-xs text-neutral-400 font-semibold block mb-1.5">
                    Seu Nome Completo
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Nome e Sobrenome"
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-2xl px-4 py-3.5 text-base sm:text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-emerald-500 transition"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="text-xs text-neutral-400 font-semibold block mb-1.5">
                      CPF do Titular
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      placeholder="000.000.000-00"
                      value={buyerCpf}
                      onChange={handleCpfChange}
                      maxLength={14}
                      className="w-full bg-neutral-950 border border-neutral-800 rounded-2xl px-4 py-3.5 text-base sm:text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-emerald-500 font-mono transition"
                    />
                  </div>

                  <div>
                    <label className="text-xs text-neutral-400 font-semibold block mb-1.5">
                      WhatsApp com DDD
                    </label>
                    <input
                      type="tel"
                      inputMode="tel"
                      required
                      placeholder="(00) 00000-0000"
                      value={buyerPhone}
                      onChange={handlePhoneChange}
                      className="w-full bg-neutral-950 border border-neutral-800 rounded-2xl px-4 py-3.5 text-base sm:text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-emerald-500 font-mono transition"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-neutral-400 font-semibold block mb-1.5">
                    Seu E-mail (Para comprovante e pagamento)
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="exemplo@email.com"
                    value={buyerEmail}
                    onChange={(e) => setBuyerEmail(e.target.value)}
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-2xl px-4 py-3.5 text-base sm:text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-emerald-500 transition"
                  />
                </div>

                {errorMessage && (
                  <div className="p-3 bg-red-950/40 border border-red-500/30 rounded-2xl text-xs text-red-400 flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                {/* Resumo Organizado do Pagamento (1-5 = R$ 30,00 | >5 = R$ 20,00) */}
                <div className="p-4 bg-neutral-950 rounded-2xl border border-neutral-800/90 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] pb-2 border-b border-neutral-800/80">
                    <span className="font-bold text-neutral-300 uppercase tracking-wider text-[10px]">
                      Resumo do Pagamento
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        pricing.hasBulkDiscount
                          ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                          : 'bg-neutral-900 text-neutral-300 border-neutral-700'
                      }`}
                    >
                      {pricing.hasBulkDiscount
                        ? `Acima de ${bulkMinExclusive}: R$ ${formatCurrency(bulkPricePerTicket)}/un`
                        : `1 a ${bulkMinExclusive} números: R$ ${formatCurrency(pricePerTicket)}/un`}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="text-neutral-300">
                      {effectiveCount} {effectiveCount === 1 ? 'número' : 'números'} × R$ {formatCurrency(pricing.unitPrice)}
                    </span>
                    <div className="flex items-baseline gap-2">
                      {pricing.hasBulkDiscount && (
                        <span className="text-xs text-neutral-500 line-through">
                          R$ {formatCurrency(pricing.regularTotal)}
                        </span>
                      )}
                      <span className="font-black text-emerald-400 text-lg">
                        R$ {formatCurrency(totalAmount)}
                      </span>
                    </div>
                  </div>

                  {pricing.hasBulkDiscount ? (
                    <div className="flex items-center justify-between text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-2">
                      <span className="font-bold">
                        Desconto aplicado (R$ {formatCurrency(bulkPricePerTicket)} por número)
                      </span>
                      <span className="font-mono font-black text-emerald-400">
                        -R$ {formatCurrency(pricing.savings)}
                      </span>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-xl bg-neutral-900/80 border border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <p className="text-[11px] text-neutral-300 font-sans leading-snug">
                        Adicione mais <strong className="text-white">{bulkMinExclusive + 1 - effectiveCount}</strong> número(s) e pague apenas{' '}
                        <strong className="text-emerald-400 font-mono">R$ {formatCurrency(bulkPricePerTicket)}</strong> em cada!
                      </p>
                      {remainingAvailable >= bulkMinExclusive + 1 && (
                        <button
                          type="button"
                          onClick={() => handleQuickQty(bulkMinExclusive + 1)}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 font-bold text-[10px] whitespace-nowrap transition cursor-pointer"
                        >
                          Selecionar {bulkMinExclusive + 1} (R$ {formatCurrency((bulkMinExclusive + 1) * bulkPricePerTicket)})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* CTA Submit Button */}
                <button
                  type="submit"
                  disabled={submitting || remainingAvailable <= 0}
                  className="w-full py-4 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black rounded-2xl text-sm flex items-center justify-center gap-2 transition shadow-xl shadow-emerald-500/20 active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <>
                      <TicketIcon className="w-5 h-5 fill-neutral-950 stroke-neutral-950" />
                      <span>Pagar R$ {formatCurrency(totalAmount)} • Garantir Números</span>
                    </>
                  )}
                </button>
              </form>
            )}

            {/* Security Guarantee Badges */}
            <div className="pt-2 flex flex-wrap items-center justify-center gap-3 text-[11px] text-neutral-500">
              <span className="flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                Pix, Crédito e Débito
              </span>
              <span>•</span>
              <span className="flex items-center gap-1">
                <CreditCard className="w-3.5 h-3.5 text-emerald-500" />
                Mercado Pago Seguro
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="text-center py-20 text-neutral-500 text-xs bg-neutral-900 border border-neutral-800 rounded-3xl p-8">
          Nenhuma rifa ativa no momento.
        </div>
      )}

      {/* Modal de Compartilhamento da Rifa */}
      {isShareModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-neutral-900 border border-neutral-800 p-6 rounded-3xl w-full max-w-sm space-y-4 shadow-2xl relative">
            <div className="flex justify-between items-center pb-2 border-b border-neutral-800">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <Share2 className="w-4 h-4 text-emerald-400" />
                Compartilhar Rifa
              </h3>
              <button
                type="button"
                onClick={() => setIsShareModalOpen(false)}
                className="p-1 text-neutral-400 hover:text-white transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="p-3 bg-neutral-950 rounded-2xl border border-neutral-800 flex items-center gap-3">
                <img
                  src={campaign?.imageUrl || 'https://i.postimg.cc/PqCc2GLm/fundo.png'}
                  alt={campaign?.title}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/banner_fundo.png'; }}
                  className="w-12 h-12 rounded-xl object-cover bg-neutral-900 border border-neutral-800 flex-shrink-0"
                />
                <div className="overflow-hidden">
                  <p className="text-xs font-bold text-white truncate">{campaign?.title}</p>
                  <p className="text-[11px] text-emerald-400 font-mono font-semibold">
                    R$ {formatCurrency(pricePerTicket)}/un (6+ por R$ {formatCurrency(bulkPricePerTicket)}) • {totalTickets} números
                  </p>
                </div>
              </div>

              {/* Botão WhatsApp */}
              <button
                type="button"
                onClick={handleWhatsAppShare}
                className="w-full py-3 px-4 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 font-bold rounded-2xl text-xs flex items-center justify-center gap-2 transition cursor-pointer active:scale-98"
              >
                <MessageCircle className="w-4 h-4 text-emerald-400" />
                Compartilhar no WhatsApp
              </button>

              {/* Copiar Link */}
              <div className="space-y-1.5 pt-1">
                <label className="text-[11px] font-semibold text-neutral-400 block">
                  Link direto da rifa:
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    readOnly
                    value={shareUrl}
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-3 py-2 text-xs font-mono text-neutral-300 truncate focus:outline-none select-all"
                  />
                  <button
                    type="button"
                    onClick={handleCopyShareLink}
                    className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-bold text-xs rounded-xl flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap active:scale-95"
                  >
                    {copiedLink ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedLink ? 'Copiado!' : 'Copiar'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Checkout Transparente Mercado Pago Bricks (Pix, Cartão de Crédito e Débito) */}
      {isCheckoutModalOpen && checkoutOrder && (
        <div
          className="fixed inset-0 bg-black/85 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 z-50 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mp-checkout-modal-title"
        >
          <div className="bg-neutral-900 border-t sm:border border-neutral-800 rounded-t-3xl sm:rounded-3xl w-full sm:max-w-lg shadow-2xl overflow-hidden sm:my-auto max-h-[95dvh] sm:max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="px-5 py-4 bg-neutral-950/90 border-b border-neutral-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                  <CreditCard className="w-4 h-4" />
                </div>
                <div>
                  <h2 id="mp-checkout-modal-title" className="text-sm font-black text-white leading-tight">
                    Finalizar Pagamento
                  </h2>
                  <p className="text-[10px] text-neutral-400">
                    Checkout Transparente • Mercado Pago
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseCheckoutModal}
                aria-label="Fechar janela de pagamento"
                className="p-1.5 rounded-xl text-neutral-400 hover:text-white hover:bg-neutral-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-5 overflow-y-auto">
              <MercadoPagoBricksCheckout
                order={checkoutOrder}
                onPaymentApproved={() => {
                  setManualSelectedNumbers([]);
                  setTicketsCount(1);
                }}
                onViewReceipt={handleModalViewReceipt}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
