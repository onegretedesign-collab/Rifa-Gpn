import React, { useState, useMemo } from 'react';
import { Search, Check, Lock, Radio } from 'lucide-react';
import { formatTicketNumber, formatCurrency } from '../utils/raffle';

interface TicketGridProps {
  totalTickets: number;
  selectedNumbers: number[];
  paidNumbers?: Set<number>;
  unavailableNumbers?: Set<number>;
  onToggleNumber: (num: number) => void;
  pricePerTicket: number;
}

export default function TicketGrid({
  totalTickets = 1000,
  selectedNumbers,
  paidNumbers = new Set(),
  unavailableNumbers,
  onToggleNumber,
  pricePerTicket
}: TicketGridProps) {
  const [activeRange, setActiveRange] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const rangeTabs = useMemo(() => {
    const step = 100;
    const tabs: Array<{ id: string; label: string; start: number; end: number }> = [];
    for (let start = 1; start <= totalTickets; start += step) {
      const end = Math.min(start + step - 1, totalTickets);
      tabs.push({
        id: `${start}-${end}`,
        label: `${formatTicketNumber(start)} - ${formatTicketNumber(end)}`,
        start,
        end
      });
    }
    return tabs;
  }, [totalTickets]);

  const effectiveUnavailable = useMemo(() => {
    return unavailableNumbers || paidNumbers;
  }, [unavailableNumbers, paidNumbers]);

  const selectedSet = useMemo(() => new Set(selectedNumbers), [selectedNumbers]);

  // Quantidade de números já saídos e disponíveis
  const soldCount = effectiveUnavailable.size;
  const availableCount = Math.max(0, totalTickets - soldCount);

  // Filtered numbers 1 to totalTickets
  const displayedTickets = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (trimmed !== '') {
      const searchNum = parseInt(trimmed, 10);
      if (!isNaN(searchNum) && searchNum >= 1 && searchNum <= totalTickets) {
        return [searchNum];
      }
      const matches: number[] = [];
      for (let i = 1; i <= totalTickets && matches.length < 60; i++) {
        if (formatTicketNumber(i).includes(trimmed)) {
          matches.push(i);
        }
      }
      return matches;
    }

    let start = 1;
    let end = totalTickets;

    if (activeRange !== 'all') {
      const matchedTab = rangeTabs.find((tab) => tab.id === activeRange);
      if (matchedTab) {
        start = matchedTab.start;
        end = matchedTab.end;
      }
    }

    const result: number[] = [];
    for (let i = start; i <= end; i++) {
      result.push(i);
    }
    return result;
  }, [searchQuery, activeRange, totalTickets, rangeTabs]);

  return (
    <div className="bg-neutral-950/70 border border-neutral-800 rounded-2xl p-3 sm:p-5 space-y-3.5">
      {/* Top Header with Live Real-time Indicator */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-neutral-800">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm sm:text-base font-black text-white">
              Grade Oficial (1 a {totalTickets})
            </h3>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
              Tempo Real
            </span>
          </div>
        </div>

        {/* Search within grid */}
        <div className="relative w-full sm:w-52">
          <input
            type="text"
            inputMode="numeric"
            placeholder="Buscar número (ex: 042)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value.replace(/\D/g, ''))}
            className="w-full bg-neutral-900 border border-neutral-800 rounded-xl py-2.5 pl-9 pr-3 text-base sm:text-xs text-white placeholder-neutral-500 font-mono focus:outline-none focus:border-emerald-500 transition"
          />
          <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-3 sm:top-2.5" />
        </div>
      </div>

      {/* Live Counter Summary: Disponíveis, Vendidos, Escolhidos */}
      <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
        {/* Disponíveis */}
        <div className="px-2.5 py-2 rounded-xl bg-neutral-900 border border-neutral-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-2 h-2 rounded-full bg-neutral-500 shrink-0" />
            <span className="text-neutral-400 font-semibold text-[10px] sm:text-xs truncate">
              Disponíveis
            </span>
          </div>
          <span className="font-mono font-bold text-emerald-400 text-xs sm:text-sm shrink-0">
            {availableCount}
          </span>
        </div>

        {/* Vendidos */}
        <div className="px-2.5 py-2 rounded-xl bg-red-950/20 border border-red-500/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
            <span className="text-red-300 font-semibold text-[10px] sm:text-xs truncate">
              Vendidos
            </span>
          </div>
          <span className="font-mono font-bold text-red-400 text-xs sm:text-sm shrink-0">
            {soldCount}
          </span>
        </div>

        {/* Escolhidos */}
        <div className="px-2.5 py-2 rounded-xl bg-emerald-950/20 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
            <span className="text-emerald-300 font-semibold text-[10px] sm:text-xs truncate">
              Escolhidos
            </span>
          </div>
          <span className="font-mono font-bold text-emerald-400 text-xs sm:text-sm shrink-0">
            {selectedNumbers.length}
          </span>
        </div>
      </div>

      {/* Quick Interval Range Filter Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 text-xs font-mono">
        <button
          type="button"
          onClick={() => { setActiveRange('all'); setSearchQuery(''); }}
          className={`px-3 py-2 rounded-xl transition cursor-pointer font-bold shrink-0 whitespace-nowrap ${
            activeRange === 'all' && searchQuery === ''
              ? 'bg-emerald-500 text-neutral-950 shadow-md shadow-emerald-500/20'
              : 'bg-neutral-900 text-neutral-400 hover:text-white border border-neutral-800'
          }`}
        >
          Todos ({totalTickets})
        </button>
        {rangeTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => { setActiveRange(tab.id); setSearchQuery(''); }}
            className={`px-3 py-2 rounded-xl transition cursor-pointer font-bold shrink-0 whitespace-nowrap ${
              activeRange === tab.id && searchQuery === ''
                ? 'bg-emerald-500 text-neutral-950 shadow-md shadow-emerald-500/20'
                : 'bg-neutral-900 text-neutral-400 hover:text-white border border-neutral-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Numbers Grid in Responsive Layout */}
      <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-1.5 max-h-80 overflow-y-auto pr-1 select-none">
        {displayedTickets.map((num) => {
          const isTaken = effectiveUnavailable.has(num);
          const isSelected = selectedSet.has(num);

          return (
            <button
              key={num}
              type="button"
              disabled={isTaken}
              onClick={() => onToggleNumber(num)}
              className={`min-h-[40px] py-2 px-1 text-center font-mono text-xs font-bold rounded-xl flex items-center justify-center relative cursor-pointer transition-all ${
                isTaken
                  ? 'bg-red-950/40 text-red-400 line-through cursor-not-allowed border border-red-500/30 opacity-75'
                  : isSelected
                  ? 'bg-emerald-500 text-neutral-950 font-extrabold shadow-md shadow-emerald-500/30 scale-105 z-10'
                  : 'bg-neutral-950 text-neutral-300 border border-neutral-800 hover:border-emerald-500/50 hover:text-white'
              }`}
              title={isTaken ? `Número #${formatTicketNumber(num)} - Já saiu (Indisponível)` : `Número #${formatTicketNumber(num)} - Disponível por R$ ${formatCurrency(pricePerTicket)}`}
            >
              <span>{formatTicketNumber(num)}</span>
              {isSelected && (
                <span className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-neutral-950 text-emerald-400 rounded-full flex items-center justify-center border border-emerald-500 shadow-sm">
                  <Check className="w-2 h-2 stroke-[3]" />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
