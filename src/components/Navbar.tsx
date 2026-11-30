import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Search, ShieldCheck, LayoutDashboard, Ticket } from 'lucide-react';

export default function Navbar() {
  const location = useLocation();

  return (
    <header className="sticky top-0 z-40 w-full backdrop-blur-md bg-neutral-950/90 border-b border-neutral-800/80 print:hidden">
      <div className="w-full max-w-6xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2">
        {/* Logo / Brand */}
        <Link to="/" className="flex items-center gap-2 sm:gap-2.5 group min-w-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-emerald-600 to-emerald-400 flex items-center justify-center text-neutral-950 font-black shadow-lg shadow-emerald-500/20 group-hover:scale-105 transition-transform shrink-0">
            <Ticket className="w-5 h-5 fill-neutral-950 stroke-neutral-950" />
          </div>
          <div className="flex flex-col min-w-0">
            <span className="font-extrabold text-base sm:text-lg tracking-tight text-white leading-tight truncate">
              Rifashow<span className="text-emerald-400">gpn</span>
            </span>
            <span className="text-[10px] text-neutral-400 font-medium tracking-wide truncate">
              Sorteios 100% Seguros
            </span>
          </div>
        </Link>

        {/* Navigation Actions */}
        <nav className="flex items-center gap-1.5 sm:gap-3 shrink-0" aria-label="Navegação principal">
          <Link
            to="/meus-bilhetes"
            className={`flex items-center gap-1.5 text-xs font-semibold px-3 min-h-[40px] rounded-xl border transition-all whitespace-nowrap ${
              location.pathname === '/meus-bilhetes'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                : 'bg-neutral-900/90 border-neutral-800 text-neutral-300 hover:text-white hover:border-neutral-700'
            }`}
          >
            <Search className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Meus Bilhetes</span>
          </Link>

          <Link
            to="/admin"
            className={`flex items-center justify-center gap-1.5 text-xs font-semibold px-3 min-h-[40px] rounded-xl border transition-all whitespace-nowrap ${
              location.pathname === '/admin'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                : 'bg-neutral-900/90 border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700'
            }`}
            title="Painel Administrativo"
            aria-label="Painel Administrativo"
          >
            <LayoutDashboard className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-neutral-400 shrink-0" />
            <span className="hidden sm:inline">Admin</span>
          </Link>
        </nav>
      </div>
    </header>
  );
}
