import { useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { X, Lock, Unlock } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { filtrarTrabajadoresPorNombre, ordenarPorUsoReciente } from "@/lib/sugerencias-obra";
import { cargarIdsRecientes, guardarIdReciente } from "@/lib/recent-options";

interface Trabajador {
  id: number;
  nombre: string;
  activo?: boolean;
}

export interface DistribucionItem {
  trabajadorId: number;
  valor: number;
  fijado: boolean;
}

interface Props {
  trabajadores: Trabajador[];
  total: number;
  seleccionados: number[];
  fijados: Record<number, number>;
  onChangeSeleccionados: (ids: number[]) => void;
  onChangeFijados: (fijados: Record<number, number>) => void;
  searchable?: boolean;
  disabled?: boolean;
  recentlyUsedIds?: number[];
  recentKey?: string;
}

export function calcularDistribucion(total: number, seleccionados: number[], fijados: Record<number, number>): DistribucionItem[] {
  const totalRedondeado = Math.round(total) || 0;
  const fijadosIds = seleccionados.filter((id) => fijados[id] !== undefined);
  const autoIds = seleccionados.filter((id) => fijados[id] === undefined);
  const sumaFijados = fijadosIds.reduce((s, id) => s + Math.round(fijados[id] || 0), 0);
  const restante = Math.max(0, totalRedondeado - sumaFijados);

  const n = autoIds.length;
  const base = n > 0 ? Math.floor(restante / n) : 0;
  const extra = n > 0 ? restante - base * n : 0;

  const resultado: DistribucionItem[] = [];
  fijadosIds.forEach((id) => resultado.push({ trabajadorId: id, valor: Math.round(fijados[id]), fijado: true }));
  autoIds.forEach((id, i) => resultado.push({ trabajadorId: id, valor: base + (i < extra ? 1 : 0), fijado: false }));
  return resultado;
}

export function ManoObraSelector({
  trabajadores,
  total,
  seleccionados,
  fijados,
  onChangeSeleccionados,
  onChangeFijados,
  searchable = false,
  disabled = false,
  recentlyUsedIds = [],
  recentKey,
}: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const [idsRecientesGuardados, setIdsRecientesGuardados] = useState(() =>
    recentKey ? cargarIdsRecientes(recentKey).map(Number).filter(Number.isInteger) : [],
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const idsRecientesActivos = recentlyUsedIds.length > 0
    ? recentlyUsedIds
    : idsRecientesGuardados;
  const trabajadoresDisponibles = useMemo(
    () => trabajadores.filter(
      (trabajador) =>
        trabajador.activo !== false ||
        seleccionados.includes(trabajador.id),
    ),
    [trabajadores, seleccionados],
  );
  const trabajadoresFiltrados = useMemo(
    () => filtrarTrabajadoresPorNombre(
      ordenarPorUsoReciente(
        trabajadoresDisponibles,
        idsRecientesActivos,
      ),
      busqueda,
    ),
    [trabajadoresDisponibles, idsRecientesActivos, busqueda],
  );

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        triggerRef.current && !triggerRef.current.contains(target) &&
        !(portalRef.current && portalRef.current.contains(target))
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const abrir = () => {
    setBusqueda("");
    const el = triggerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const width = 288; // w-72
      let left = rect.left;
      if (left + width > window.innerWidth - 16) left = window.innerWidth - width - 16;
      setPos({ top: rect.bottom + 4, left });
    }
    setIsOpen((o) => !o);
  };

  useEffect(() => {
    if (!isOpen) return;
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = 288;
      let left = rect.left;
      if (left + width > window.innerWidth - 16) left = window.innerWidth - width - 16;
      setPos({ top: rect.bottom + 4, left });
    };
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [isOpen]);

  useEffect(() => {
    if (disabled) setIsOpen(false);
  }, [disabled]);

  const distribucion = useMemo(() => calcularDistribucion(total, seleccionados, fijados), [total, seleccionados, fijados]);
  const totalRedondeado = Math.round(total) || 0;
  const sumaFijados = seleccionados
    .filter((id) => fijados[id] !== undefined)
    .reduce((s, id) => s + Math.round(fijados[id] || 0), 0);
  const excede = sumaFijados > totalRedondeado;

  const toggleTrabajador = (id: number) => {
    if (seleccionados.includes(id)) {
      onChangeSeleccionados(seleccionados.filter((t) => t !== id));
      const { [id]: _omit, ...rest } = fijados;
      onChangeFijados(rest);
    } else {
      onChangeSeleccionados([...seleccionados, id]);
      if (recentKey) {
        setIdsRecientesGuardados((actuales) =>
          guardarIdReciente(recentKey, String(id), actuales.map(String)).map(Number),
        );
      }
    }
  };

  const fijarValor = (id: number, valorStr: string) => {
    const valor = parseFloat(valorStr);
    if (valorStr === "" || isNaN(valor)) {
      const { [id]: _omit, ...rest } = fijados;
      onChangeFijados(rest);
      return;
    }
    onChangeFijados({ ...fijados, [id]: valor });
  };

  const liberar = (id: number) => {
    const { [id]: _omit, ...rest } = fijados;
    onChangeFijados(rest);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={abrir}
        disabled={disabled}
        className="w-full text-left px-2 py-1.5 rounded-lg border border-yellow-500/50 bg-yellow-500/10 text-xs font-medium text-yellow-400 hover:bg-yellow-500/20 transition-all disabled:cursor-not-allowed disabled:opacity-60"
      >
        {seleccionados.length > 0 ? `${seleccionados.length} trabajador${seleccionados.length === 1 ? "" : "es"}` : "Seleccionar trabajadores"}
      </button>

      {isOpen && pos && createPortal(
        <div
          ref={portalRef}
          style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 9999 }}
          className="w-72 rounded-xl border border-border bg-card shadow-2xl overflow-hidden"
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <p className="text-xs font-semibold text-foreground">Mano de obra — {formatCurrency(totalRedondeado)}</p>
            <button type="button" onClick={() => setIsOpen(false)} className="text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {searchable && (
            <div className="border-b border-border px-3 py-2">
              <input
                type="search"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                disabled={disabled}
                placeholder="Buscar trabajador..."
                aria-label="Buscar trabajador"
                className="w-full bg-background border border-border px-2 py-1.5 rounded-lg text-sm"
              />
              {idsRecientesActivos.length > 0 && (
                <p className="mt-1 text-[10px] text-muted-foreground">Los trabajadores recientes aparecen primero.</p>
              )}
            </div>
          )}

          <div className="max-h-64 overflow-y-auto p-2 space-y-1">
            {trabajadoresDisponibles.length === 0 && (
              <p className="text-xs text-muted-foreground px-2 py-3 text-center">
                No hay trabajadores activos disponibles.
              </p>
            )}
            {trabajadoresDisponibles.length > 0 && trabajadoresFiltrados.length === 0 && (
              <p className="text-xs text-muted-foreground px-2 py-3 text-center">
                No hay trabajadores que coincidan con la búsqueda.
              </p>
            )}
            {trabajadoresFiltrados.map((t) => {
              const seleccionado = seleccionados.includes(t.id);
              const inactivo = t.activo === false;
              const item = distribucion.find((d) => d.trabajadorId === t.id);
              const fijado = fijados[t.id] !== undefined;

              return (
                <div key={t.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${seleccionado ? "bg-yellow-500/10" : "hover:bg-muted"}`}>
                  <input type="checkbox" checked={seleccionado} onChange={() => toggleTrabajador(t.id)} disabled={disabled || inactivo} className="accent-yellow-500" />
                  <span className="flex-1 truncate text-sm text-foreground">
                    {t.nombre}
                    {inactivo && <span className="ml-1 text-[10px] text-muted-foreground">Inactivo · histórico</span>}
                  </span>
                  {seleccionado && (
                    <>
                      <input
                        type="number"
                        step="1"
                        placeholder={String(item?.valor ?? 0)}
                        value={fijado ? String(Math.round(fijados[t.id])) : ""}
                        onChange={(e) => fijarValor(t.id, e.target.value)}
                        disabled={disabled || inactivo}
                        className="w-20 bg-background border border-border px-1.5 py-1 rounded-md text-xs text-right focus:ring-1 focus:ring-yellow-500 outline-none"
                      />
                      {fijado ? (
                        <button type="button" onClick={() => liberar(t.id)} disabled={disabled || inactivo} title="Volver a automático" className="text-yellow-500 hover:text-yellow-400 disabled:opacity-50">
                          <Lock className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <Unlock className="h-3.5 w-3.5 text-muted-foreground/40" />
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div className="border-t border-border px-3 py-2">
            {excede ? (
              <p className="text-xs text-destructive font-medium">
                Los valores fijados (${sumaFijados.toLocaleString("es-CO")}) superan el total (${totalRedondeado.toLocaleString("es-CO")}).
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">Suma total: {formatCurrency(distribucion.reduce((s, d) => s + d.valor, 0))}</p>
            )}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}