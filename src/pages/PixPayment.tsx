import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, normalizeTimestamp } from '../services/firebaseConfig';
import { Loader2, ArrowLeft, ShieldCheck, AlertCircle } from 'lucide-react';
import MercadoPagoBricksCheckout from '../components/MercadoPagoBricksCheckout';

export default function PixPayment() {
  const { orderId } = useParams();
  const navigate = useNavigate();
  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (!orderId) {
      setLoading(false);
      return;
    }

    const path = `orders/${orderId}`;
    const orderRef = doc(db, 'orders', orderId);
    const unsubscribe = onSnapshot(
      orderRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          setOrder({
            id: docSnap.id,
            ...data,
            buyer_name: data.buyer_name || data.buyer_display_name || 'Participante',
            buyer_phone: data.buyer_phone || (data.phone_last4 ? `••••-${data.phone_last4}` : ''),
            createdAt: normalizeTimestamp(data.createdAt),
            paidAt: normalizeTimestamp(data.paidAt)
          });
        } else {
          setOrder(null);
        }
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        handleFirestoreError(err, OperationType.GET, path);
      }
    );

    return () => unsubscribe();
  }, [orderId]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-emerald-500" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-3xl p-6 text-center space-y-4 shadow-2xl">
          <AlertCircle className="w-10 h-10 text-amber-400 mx-auto" />
          <div>
            <h1 className="text-lg font-black text-white">Pedido não encontrado</h1>
            <p className="text-xs text-neutral-400 mt-1">
              Não localizamos este pedido no sistema. Volte à página inicial para escolher seus números.
            </p>
          </div>
          <Link
            to="/"
            className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black text-xs transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Voltar para a Rifa</span>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100dvh-3.5rem)] w-full flex flex-col items-center px-0 sm:px-4 sm:py-5 pb-12">
      {/* Top back bar */}
      <div className="w-full max-w-full sm:max-w-lg flex items-center justify-between px-4 sm:px-0 py-3 sm:py-2 sm:mb-2">
        <Link to="/" className="text-xs text-neutral-400 hover:text-white flex items-center gap-1 transition">
          <ArrowLeft className="w-4 h-4" /> Voltar para a rifa
        </Link>
        <span className="text-xs font-mono text-neutral-500">
          Pedido #{order.id?.slice(-6).toUpperCase()}
        </span>
      </div>

      <div className="w-full max-w-full sm:max-w-lg bg-neutral-900 border-y sm:border border-neutral-800 rounded-none sm:rounded-3xl p-4 sm:p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between pb-4 border-b border-neutral-800">
          <div>
            <span className="text-sm font-black text-white block">Rifashowgpn</span>
            <span className="text-[11px] text-neutral-400">
              Checkout Transparente • Mercado Pago
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400 px-2.5 py-1 bg-emerald-500/10 border border-emerald-500/20 rounded-full">
            <ShieldCheck className="w-3.5 h-3.5" />
            Ambiente Seguro
          </span>
        </div>

        <MercadoPagoBricksCheckout
          order={{
            id: order.id,
            buyer_name: order.buyer_name,
            buyer_phone: order.buyer_phone,
            buyer_cpf: order.buyer_cpf,
            buyer_email: order.buyer_email,
            selected_numbers: order.selected_numbers || [],
            total_amount: Number(order.total_amount || 0),
            paymentId: order.paymentId || order.pix_payment_id,
            status: order.status
          }}
          initialPaymentId={order.paymentId || order.pix_payment_id || null}
          onViewReceipt={() => navigate(`/comprovante/${order.id}`)}
        />
      </div>
    </div>
  );
}
