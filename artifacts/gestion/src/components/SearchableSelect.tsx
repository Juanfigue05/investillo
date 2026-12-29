import { useState, useRef, useEffect, useMemo, useDeferredValue } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import {
  coincideConTerminosBusqueda,
  crearTerminosBusqueda,
  formatCurrencyDecimal,
  normalizarTextoBusqueda,
} from "@/lib/utils";
import {
  cargarIdsRecientes,
  guardarIdReciente,
  ordenarOpcionesConPrioridad,
} from "@/lib/recent-options";

export interface ProductoOpcion {
  id: string;
  recentId?: string;
  nombre: string;
  codigo?: string;
  marca?: string;
  tipo?: string;
  referencia?: string;
  adicional?: string;
  precioCompra?: number;
  precioVenta?: number;
  stockActual?: number;
  stockMinimo?: number;
  special?: "manoobra" | "abono";
  alwaysFirst?: boolean;
}

type CampoDetalle = "codigo" | "marca" | "tipo" | "referencia" | "adicional" | "stock";
const MAX_VISIBLE_OPTIONS = 50;

export function SearchableSelect({
  opciones,
  value,
  onChange,
  placeholder,
  allowCustom = false,
  camposDetalle = ["codigo", "marca", "referencia", "tipo", "adicional", "stock"],
  recentKey,
  compact = false,
  disabled = false,
}: {
  opciones: ProductoOpcion[];
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  allowCustom?: boolean;
  camposDetalle?: CampoDetalle[];
  recentKey?: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busqueda, setBusqueda] = useState("");
  const [limiteResultados, setLimiteResultados] = useState(MAX_VISIBLE_OPTIONS);
  const busquedaDiferida = useDeferredValue(busqueda);
  const [idsRecientes, setIdsRecientes] = useState(() =>
    recentKey ? cargarIdsRecientes(recentKey) : [],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const [dropdownRect, setDropdownRect] = useState<DOMRect | null>(null);
  const [openAbove, setOpenAbove] = useState(false);

  const selected = useMemo(
    () => opciones.find((opcion) => opcion.id === value),
    [opciones, value],
  );
  const indiceOpciones = useMemo(
    () => open ? opciones.map((opcion) => ({
      opcion,
      texto: normalizarTextoBusqueda([
        opcion.nombre,
        opcion.codigo,
        opcion.marca,
        opcion.tipo,
        opcion.referencia,
        opcion.adicional,
      ].filter(Boolean).join(" ")),
    })) : [],
    [opciones, open],
  );
  const terminosBusqueda = useMemo(
    () => crearTerminosBusqueda(busquedaDiferida),
    [busquedaDiferida],
  );
  const updatePosition = () => {
    if (triggerRef.current) setDropdownRect(triggerRef.current.getBoundingClientRect());
  };

  const filtered = useMemo(
    () => ordenarOpcionesConPrioridad(
      open
        ? indiceOpciones
            .filter(({ texto }) => coincideConTerminosBusqueda(terminosBusqueda, texto))
            .map(({ opcion }) => opcion)
        : [],
      idsRecientes,
      Boolean(recentKey),
    ),
    [open, indiceOpciones, terminosBusqueda, idsRecientes, recentKey],
  );
  const opcionesVisibles = filtered.slice(0, limiteResultados);
  const resultadosAlDia = busquedaDiferida === busqueda;
  const hayRecientesVisibles = filtered.some((opcion) =>
    idsRecientes.includes(opcion.recentId ?? opcion.id),
  );
  const actualizarBusqueda = (valor: string) => {
    setBusqueda(valor);
    setLimiteResultados(MAX_VISIBLE_OPTIONS);
  };

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        containerRef.current && !containerRef.current.contains(target) &&
        !(portalRef.current && portalRef.current.contains(target))
      ) {
        setOpen(false);
        actualizarBusqueda("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open]);

  const handleSelect = (id: string) => {
    const opcion = opciones.find((actual) => actual.id === id);
    if (recentKey && opcion && !opcion.special) {
      setIdsRecientes((actuales) =>
        guardarIdReciente(recentKey, opcion.recentId ?? id, actuales),
      );
    }
    onChange(id);
    setOpen(false);
    actualizarBusqueda("");
  };

  const handleToggle = () => {
    if (disabled) return;
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setDropdownRect(rect);
      setOpenAbove(rect.bottom + 420 > window.innerHeight && rect.top > 220);
    }
    setOpen((prev) => !prev);
    if (!open) actualizarBusqueda("");
  };

  return (
    <div ref={containerRef} className={`relative w-full ${compact ? "min-w-0" : "min-w-[160px]"}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        className="w-full flex items-center justify-between bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none text-left disabled:cursor-not-allowed disabled:opacity-70"
      >
        <span
          title={selected?.nombre}
          className={`min-w-0 truncate ${selected ? "text-foreground" : "text-muted-foreground"}`}
        >
          {selected ? selected.nombre : placeholder || "Seleccionar..."}
        </span>
        <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0 ml-2" />
      </button>

      {open && dropdownRect && createPortal(
        <div
          ref={(el) => { portalRef.current = el; }}
          style={{
            position: "fixed",
            top: openAbove ? undefined : dropdownRect.bottom + 4,
            bottom: openAbove ? window.innerHeight - dropdownRect.top + 4 : undefined,
            left: dropdownRect.left,
            width: Math.max(dropdownRect.width, 420),
            maxWidth: "min(520px, 92vw)",
            zIndex: 9999,
          }}
          className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden"
        >
          <div className="p-2 border-b border-border">
            <input
              autoFocus
              type="text"
              placeholder="Buscar por nombre, código, referencia, tipo o marca..."
              value={busqueda}
              onChange={(e) => actualizarBusqueda(e.target.value)}
              className="w-full bg-background border border-border px-3 py-1.5 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
            />
          </div>
          <div className="max-h-[51vh] overflow-y-auto">
            {!resultadosAlDia ? (
              <p className="py-4 text-center text-sm text-muted-foreground">Buscando...</p>
            ) : filtered.length === 0 ? (
              allowCustom && busqueda.trim() ? (
                <button type="button" onClick={() => handleSelect(busqueda.trim())} className="w-full text-left px-3 py-3 text-sm text-primary hover:bg-muted">
                  Usar “{busqueda.trim()}”
                </button>
              ) : <p className="text-center py-4 text-muted-foreground text-sm">Sin resultados</p>
            ) : (
              <>
              <p className="sticky top-0 z-10 bg-card px-3 py-1 text-[10px] text-muted-foreground border-b border-border">
                {filtered.length > opcionesVisibles.length
                  ? `Mostrando ${opcionesVisibles.length} de ${filtered.length} resultados`
                  : `${filtered.length} resultado${filtered.length === 1 ? "" : "s"}`}
                {hayRecientesVisibles && " · usados recientemente primero"}
              </p>
              {opcionesVisibles.map((o) => {
                const sinStock = o.stockActual === 0;
                const pocoStock = !sinStock && o.stockActual !== undefined && o.stockMinimo !== undefined && o.stockActual <= o.stockMinimo;
                const detalles = camposDetalle.flatMap((campo) => {
                  if (campo === "stock") {
                    return o.stockActual === undefined ? [] : [{
                      valor: `Stock: ${o.stockActual}${sinStock ? " ⚠ Sin existencias" : pocoStock ? " ⚠ Poco stock" : ""}`,
                      className: sinStock ? "text-destructive font-medium" : pocoStock ? "text-amber-400 font-medium" : "",
                    }];
                  }
                  const valor = o[campo];
                  if (!valor) return [];
                  return [{
                    valor: campo === "referencia" ? `Ref: ${valor}` : valor,
                    className: campo === "codigo" ? "font-mono" : "",
                  }];
                });
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => handleSelect(o.id)}
                    className={`w-full text-left px-3 py-2.5 hover:bg-muted transition-colors border-b border-border/40 last:border-0 ${
                      o.special === "manoobra" ? "text-yellow-400" :
                      o.special === "abono" ? "text-blue-400" : "text-foreground"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-sm truncate">{o.nombre}</span>
                      {o.precioVenta !== undefined && (
                        <span className="text-sm font-bold text-primary flex-shrink-0">{formatCurrencyDecimal(o.precioVenta)}</span>
                      )}
                    </div>
                    {detalles.length > 0 && (
                      <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground flex-wrap">
                        {detalles.map((detalle, indice) => (
                          <span key={indice}>
                            {indice > 0 && " · "}
                            <span className={detalle.className}>{detalle.valor}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}
              {opcionesVisibles.length < filtered.length && (
                <button
                  type="button"
                  onClick={() => setLimiteResultados((actual) => actual + MAX_VISIBLE_OPTIONS)}
                  className="w-full border-t border-border px-3 py-2.5 text-sm font-medium text-primary hover:bg-muted"
                >
                  Mostrar más resultados
                </button>
              )}
              </>
            )}
            {resultadosAlDia && allowCustom && busqueda.trim() && filtered.length > 0 && !selected && (
              <button type="button" onClick={() => handleSelect(busqueda.trim())} className="w-full text-left px-3 py-3 text-sm text-primary hover:bg-muted border-t border-border">
                Usar “{busqueda.trim()}”
              </button>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}