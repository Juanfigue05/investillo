import { useState, useRef, useEffect, useMemo, useDeferredValue } from "react";
import { createPortal } from "react-dom";
import { Calculator, Minus, X, Plus, ShoppingCart } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import {
  crearVenta,
  getGetInventarioQueryKey,
  useGetInventario,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { encolarOperacion, esFalloDeRed } from "@/lib/offline-db";
import {
  coincideConTerminosBusqueda,
  crearTerminosBusqueda,
  fechaHoyColombia,
  formatCurrency,
  formatCurrencyDecimal,
  normalizarTextoBusqueda,
} from "@/lib/utils";
import { toast } from "@/hooks/use-toast";
import { crearVentaDiariaDesdeConsulta } from "@/lib/venta-desde-consulta";

interface LineaConsulta {
  id: string;
  productoId: string;
  cantidad: string;
}

const MAX_VISIBLE_PRODUCTOS = 50;

function nuevaLineaConsulta(): LineaConsulta {
  return { id: crypto.randomUUID(), productoId: "", cantidad: "1" };
}

export function FloatingPriceCheck({ topbar, requestsEnabled = true }: { topbar?: boolean; requestsEnabled?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const [lineas, setLineas] = useState<LineaConsulta[]>([nuevaLineaConsulta()]);
  const [busquedas, setBusquedas] = useState<string[]>([""]);
  const [dropdownOpen, setDropdownOpen] = useState<number | null>(null);
  const { data: productos } = useGetInventario({ query: { queryKey: getGetInventarioQueryKey(), enabled: isOpen && requestsEnabled } });
  const queryClient = useQueryClient();
  const operationIdsRef = useRef(new Map<string, string>());
  const [dialogoVentaAbierto, setDialogoVentaAbierto] = useState(false);
  const [referenciaVenta, setReferenciaVenta] = useState("VENTA");
  const [guardandoVentas, setGuardandoVentas] = useState(false);
  const [errorVenta, setErrorVenta] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const [dropdownPos, setDropdownPos] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const productosPorId = useMemo(
    () => new Map((productos || []).map((producto) => [String(producto.id), producto])),
    [productos],
  );
  const productosIndexados = useMemo(
    () => (productos || []).map((producto) => ({
      producto,
      texto: normalizarTextoBusqueda([
        producto.nombre,
        producto.codigo,
        producto.marca,
        producto.tipo,
        producto.referencia,
        producto.adicional,
      ].filter(Boolean).join(" ")),
    })),
    [productos],
  );
  const busquedaActiva = dropdownOpen === null ? "" : busquedas[dropdownOpen] || "";
  const busquedaDiferida = useDeferredValue(busquedaActiva);
  const terminosBusqueda = useMemo(
    () => crearTerminosBusqueda(busquedaDiferida),
    [busquedaDiferida],
  );
  const resultadosBusqueda = useMemo(() => {
    if (dropdownOpen === null || !busquedaActiva.trim()) return { productos: [] as any[], total: 0 };
    const coincidencias = productosIndexados
      .filter(({ texto }) => coincideConTerminosBusqueda(terminosBusqueda, texto))
      .map(({ producto }) => producto);
    return {
      productos: coincidencias.slice(0, MAX_VISIBLE_PRODUCTOS),
      total: coincidencias.length,
    };
  }, [dropdownOpen, busquedaActiva, productosIndexados, terminosBusqueda]);
  const resultadosAlDia = busquedaActiva === busquedaDiferida;

  useEffect(() => {
    const closeWhenOtherPanelOpens = (event: Event) => {
      if ((event as CustomEvent<string>).detail === "notes") setIsOpen(false);
    };
    window.addEventListener("floating-panel-open", closeWhenOtherPanelOpens);
    return () => window.removeEventListener("floating-panel-open", closeWhenOtherPanelOpens);
  }, []);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        containerRef.current && !containerRef.current.contains(target) &&
        !(portalRef.current && portalRef.current.contains(target))
      ) {
        setDropdownOpen(null);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  useEffect(() => {
    if (dropdownOpen === null) return;
    const close = (e: Event) => {
      if (portalRef.current && portalRef.current.contains(e.target as Node)) return;
      setDropdownOpen(null);
    };
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  }, [dropdownOpen]);

  const openDropdown = (i: number) => {
    const el = inputRefs.current[i];
    if (el) {
      const rect = el.getBoundingClientRect();
      const espacioAbajo = window.innerHeight - rect.bottom;
      const altoMaximo = Math.min(window.innerHeight * 0.6, 480);
      const abrirArriba = espacioAbajo < altoMaximo && rect.top > espacioAbajo;
      setDropdownPos({
        top: abrirArriba ? undefined : rect.bottom + 4,
        bottom: abrirArriba ? window.innerHeight - rect.top + 4 : undefined,
        left: rect.left,
        width: rect.width,
      });
    }
    setDropdownOpen(i);
  };

  const addLinea = () => {
    if (lineas.length >= 6) return;
    setLineas((prev) => [...prev, nuevaLineaConsulta()]);
    setBusquedas((prev) => [...prev, ""]);
  };

  const removeLinea = (i: number) => {
    const linea = lineas[i];
    if (linea) operationIdsRef.current.delete(linea.id);
    setLineas((prev) => prev.filter((_, idx) => idx !== i));
    setBusquedas((prev) => prev.filter((_, idx) => idx !== i));
    setDropdownOpen(null);
  };

  const updateCantidad = (i: number, val: string) => {
    if (lineas[i]) operationIdsRef.current.delete(lineas[i].id);
    setLineas((prev) => prev.map((l, idx) => (idx === i ? { ...l, cantidad: val } : l)));
  };

  const updateBusqueda = (i: number, val: string) => {
    if (lineas[i]) operationIdsRef.current.delete(lineas[i].id);
    setBusquedas((prev) => prev.map((b, idx) => (idx === i ? val : b)));
    setLineas((prev) => prev.map((l, idx) => (idx === i ? { ...l, productoId: "" } : l)));
    openDropdown(i);
  };

  const selectProducto = (i: number, productoId: string, nombre: string) => {
    if (lineas[i]) operationIdsRef.current.delete(lineas[i].id);
    setLineas((prev) => prev.map((l, idx) => (idx === i ? { ...l, productoId } : l)));
    setBusquedas((prev) => prev.map((b, idx) => (idx === i ? nombre : b)));
    setDropdownOpen(null);
  };

  const agregarAVentasDiarias = async () => {
    const referencia = referenciaVenta.trim();
    const filasSeleccionadas = lineas.filter((linea) => linea.productoId);
    if (!referencia) {
      setErrorVenta("Escribe el No. Remisión / Ref.");
      return;
    }
    if (filasSeleccionadas.length === 0) {
      setErrorVenta("Selecciona al menos un producto para agregar.");
      return;
    }
    if (lineas.some((linea, index) => !linea.productoId && busquedas[index]?.trim())) {
      setErrorVenta("Selecciona un producto de cada búsqueda antes de continuar.");
      return;
    }
    if (!productos) {
      setErrorVenta("No se pudo cargar el inventario. Intenta nuevamente.");
      return;
    }

    const filas = [];
    try {
      for (const linea of filasSeleccionadas) {
        const producto = productos.find((item) => String(item.id) === linea.productoId);
        if (!producto) throw new Error("Uno de los productos ya no está disponible en el inventario.");
        filas.push({
          linea,
          producto,
          payload: crearVentaDiariaDesdeConsulta(
            producto,
            Number(linea.cantidad),
            fechaHoyColombia(),
            referencia,
          ),
        });
      }
    } catch (error) {
      setErrorVenta(error instanceof Error ? error.message : String(error));
      return;
    }

    setGuardandoVentas(true);
    setErrorVenta("");
    const agregadas = new Set<string>();
    const errores: string[] = [];
    let guardadasEnServidor = 0;
    let encoladasSinConexion = 0;

    try {
      for (const fila of filas) {
        const operationId =
          operationIdsRef.current.get(fila.linea.id) ?? crypto.randomUUID();
        operationIdsRef.current.set(fila.linea.id, operationId);

        try {
          if (navigator.onLine) {
            await crearVenta(fila.payload, {
              headers: { "X-Operation-Id": operationId },
            });
            guardadasEnServidor += 1;
          } else {
            await encolarOperacion({
              operationId,
              tipo: "venta",
              metodo: "POST",
              endpoint: "/ventas",
              payload: fila.payload,
            });
            encoladasSinConexion += 1;
          }
          operationIdsRef.current.delete(fila.linea.id);
          agregadas.add(fila.linea.id);
        } catch (error) {
          if (esFalloDeRed(error)) {
            try {
              await encolarOperacion({
                operationId,
                tipo: "venta",
                metodo: "POST",
                endpoint: "/ventas",
                payload: fila.payload,
              });
              operationIdsRef.current.delete(fila.linea.id);
              agregadas.add(fila.linea.id);
              encoladasSinConexion += 1;
              continue;
            } catch (errorAlEncolar) {
              errores.push(
                `${fila.producto.nombre}: ${errorAlEncolar instanceof Error ? errorAlEncolar.message : String(errorAlEncolar)}`,
              );
              continue;
            }
          }
          errores.push(
            `${fila.producto.nombre}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      if (agregadas.size > 0) {
        const lineasRestantes = lineas.filter((linea) => !agregadas.has(linea.id));
        const busquedasRestantes = busquedas.filter((_, index) => !agregadas.has(lineas[index].id));
        setLineas(lineasRestantes.length > 0 ? lineasRestantes : [nuevaLineaConsulta()]);
        setBusquedas(lineasRestantes.length > 0 ? busquedasRestantes : [""]);
        if (guardadasEnServidor > 0) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["/api/ventas"] }),
            queryClient.invalidateQueries({ queryKey: ["/api/inventario"] }),
            queryClient.invalidateQueries({ queryKey: ["/api/compras"] }),
          ]);
        }
      }

      if (errores.length > 0) {
        setErrorVenta(`No se agregaron ${errores.length} producto(s): ${errores.join(" · ")}`);
        return;
      }

      setDialogoVentaAbierto(false);
      setReferenciaVenta("VENTA");
      toast({
        title:
          encoladasSinConexion > 0
            ? guardadasEnServidor > 0
              ? "Ventas guardadas parcialmente"
              : "Venta pendiente de sincronización"
            : "Productos agregados",
        description:
          encoladasSinConexion > 0
            ? `${guardadasEnServidor} producto(s) agregados ahora; ${encoladasSinConexion} quedaron en cola y actualizarán el inventario al sincronizar.`
            : `${guardadasEnServidor} producto(s) agregados a Ventas Diarias; el inventario fue actualizado.`,
      });
    } finally {
      setGuardandoVentas(false);
    }
  };

  const calcLine = (linea: LineaConsulta) => {
    const prod = productosPorId.get(linea.productoId);
    if (!prod) return null;
    const cant = parseFloat(linea.cantidad) || 1;
    return {
      prod,
      cant,
      subtotalCompra: prod.precioCompra * cant,
      subtotalSinIva: prod.precioVentaSinIva * cant,
      subtotalConIva: Math.ceil((prod.precioVentaSinIva * 1.19) / 1000) * 1000 * cant,
    };
  };

  const calcLines = lineas.map(calcLine).filter(Boolean) as NonNullable<ReturnType<typeof calcLine>>[];
  const grandTotalCompra = calcLines.reduce((s, l) => s + l.subtotalCompra, 0);
  const grandTotalSinIva = calcLines.reduce((s, l) => s + l.subtotalSinIva, 0);
  const grandTotalConIva = calcLines.reduce((s, l) => s + l.subtotalConIva, 0);

  const panelContent = (
    <>
      {/* Header */}
      <div className="bg-muted px-4 py-3 border-b border-border grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 flex-shrink-0 rounded-t-2xl">
        <div className="min-w-0 flex items-center gap-2 text-foreground font-medium text-sm">
          <Calculator className="w-4 h-4 text-green-500" />
          <span className="truncate">Consulta Rápida de Precios</span>
        </div>
        <button
          type="button"
          onClick={() => {
            setReferenciaVenta("VENTA");
            setErrorVenta("");
            setDialogoVentaAbierto(true);
          }}
          disabled={guardandoVentas || calcLines.length === 0}
          className="justify-self-center inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3"
        >
          <ShoppingCart className="h-4 w-4 shrink-0" />
          <span className="hidden sm:inline">Agregar a Ventas Diarias</span>
          <span className="sm:hidden">Agregar</span>
        </button>
        <button
          onClick={() => setIsOpen(false)}
          className="justify-self-end p-1.5 text-muted-foreground hover:text-foreground hover:bg-background rounded-md transition-colors"
          title="Minimizar"
        >
          <Minus className="w-4 h-4" />
        </button>
      </div>

      <Dialog
        open={dialogoVentaAbierto}
        onOpenChange={(abierto) => {
          if (!guardandoVentas) setDialogoVentaAbierto(abierto);
        }}
      >
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void agregarAVentasDiarias();
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>Agregar productos a Ventas Diarias</DialogTitle>
              <DialogDescription>
                Se agregarán {calcLines.length} producto(s). El inventario solo se descontará al confirmar esta acción.
              </DialogDescription>
            </DialogHeader>
            <label className="block space-y-1.5 text-sm font-medium">
              No. Remisión / Ref
              <input
                autoFocus
                value={referenciaVenta}
                onChange={(event) => setReferenciaVenta(event.target.value)}
                maxLength={120}
                placeholder="Ej. VENTA MOSTRADOR"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 font-normal outline-none focus:ring-2 focus:ring-primary"
              />
            </label>
            {errorVenta && <p role="alert" className="text-sm text-destructive">{errorVenta}</p>}
            <DialogFooter>
              <button
                type="button"
                onClick={() => setDialogoVentaAbierto(false)}
                disabled={guardandoVentas}
                className="rounded-lg bg-muted px-4 py-2 text-sm disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={guardandoVentas}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
              >
                {guardandoVentas ? "Agregando..." : "Agregar a Ventas Diarias"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Column headers */}
      <div className="hidden px-4 pt-3 pb-1.5 grid-cols-[minmax(0,1fr)_40px_176px_16px] gap-x-1.5 sm:grid sm:grid-cols-[minmax(0,1fr)_68px_280px_20px] sm:gap-x-3 flex-shrink-0">
        <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Producto</span>
        <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider text-center">Cant.</span>
        <div className="grid grid-cols-3 gap-x-1">
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider text-right">P. Compra</span>
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider text-right">s/IVA</span>
          <span className="text-[10px] font-semibold text-green-600 uppercase tracking-wider text-right">c/IVA</span>
        </div>
        <span />
      </div>

      {/* Scrollable product rows */}
      <div className="px-4 pb-2 space-y-2 overflow-y-auto flex-1 min-h-0">
        {lineas.map((linea, i) => {
          const calc = calcLine(linea);
          const opts = dropdownOpen === i ? resultadosBusqueda.productos : [];
          const totalOpciones = dropdownOpen === i ? resultadosBusqueda.total : 0;
          const hasQ = Boolean(busquedas[i]?.trim());
          const cant = parseFloat(linea.cantidad) || 1;

          return (
            <div key={linea.id} className="space-y-1">
              <div className="grid grid-cols-[48px_minmax(0,1fr)_20px] sm:grid-cols-[minmax(0,1fr)_68px_280px_20px] gap-x-1.5 sm:gap-x-3 items-center">
                <div className="relative col-span-3 sm:col-span-1">
                  <input
                    ref={(el) => { inputRefs.current[i] = el; }}
                    type="text"
                    placeholder="Buscar producto..."
                    value={busquedas[i]}
                    onChange={(e) => updateBusqueda(i, e.target.value)}
                    onFocus={() => openDropdown(i)}
                    className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-green-500 outline-none"
                  />
                  {calc && (
                    <p className="mt-1 break-words text-xs font-medium text-foreground sm:hidden">
                      {calc.prod.nombre}
                    </p>
                  )}
                </div>
                <label className="col-start-1 row-start-2 text-[10px] text-muted-foreground sm:col-auto sm:row-auto">
                  <span className="mb-1 block text-center sm:hidden">Cant.</span>
                  <input
                    type="number"
                    min="0.25"
                    step="0.25"
                    value={linea.cantidad}
                    onChange={(e) => updateCantidad(i, e.target.value)}
                    className="w-full bg-background border border-border px-1.5 py-2 rounded-lg text-sm text-center focus:ring-1 focus:ring-green-500 outline-none"
                    placeholder="1"
                  />
                </label>
                {calc ? (
                  <div className="col-start-2 row-start-2 grid grid-cols-3 gap-x-1 sm:col-auto sm:row-auto">
                    <span className="min-w-0 text-right text-muted-foreground font-medium tabular-nums">
                      <span className="mb-1 block text-[9px] leading-tight sm:hidden">P. Compra</span>
                      <span className="block break-all text-[10px] sm:text-xs">{formatCurrencyDecimal(calc.prod.precioCompra)}</span>
                    </span>
                    <span className="min-w-0 text-right text-muted-foreground font-medium tabular-nums">
                      <span className="mb-1 block text-[9px] leading-tight sm:hidden">s/IVA</span>
                      <span className="block break-all text-[10px] sm:text-xs">{formatCurrencyDecimal(calc.prod.precioVentaSinIva)}</span>
                    </span>
                    <span className="min-w-0 text-right text-green-500 font-bold tabular-nums">
                      <span className="mb-1 block text-[9px] leading-tight sm:hidden">c/IVA</span>
                      <span className="block break-all text-[10px] sm:text-xs">{formatCurrency(Math.ceil((calc.prod.precioVentaSinIva * 1.19) / 1000) * 1000)}</span>
                    </span>
                  </div>
                ) : (
                  <div className="col-start-2 row-start-2 grid grid-cols-3 gap-x-1 text-xs text-muted-foreground/40 sm:col-auto sm:row-auto">
                    <span className="text-right">—</span><span className="text-right">—</span><span className="text-right">—</span>
                  </div>
                )}
                {lineas.length > 1 ? (
                  <button onClick={() => removeLinea(i)} className="col-start-3 row-start-2 p-0.5 text-muted-foreground hover:text-destructive rounded transition-colors sm:col-auto sm:row-auto">
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <span className="col-start-3 row-start-2 sm:col-auto sm:row-auto" />
                )}
              </div>

              {calc && cant > 1 && (
                <>
                  <div className="space-y-1 sm:hidden">
                    <p className="text-[10px] text-muted-foreground">× {cant} unidades</p>
                    <div className="grid grid-cols-3 gap-x-1 text-[10px]">
                      <span className="break-all text-right text-muted-foreground">{formatCurrency(calc.subtotalCompra)}</span>
                      <span className="break-all text-right text-muted-foreground">{formatCurrency(calc.subtotalSinIva)}</span>
                      <span className="break-all text-right font-semibold text-green-500">{formatCurrency(calc.subtotalConIva)}</span>
                    </div>
                  </div>
                  <div className="hidden grid-cols-[minmax(0,1fr)_68px_280px_20px] gap-x-3 sm:grid">
                    <div className="text-[10px] text-muted-foreground pl-1">× {cant} unidades</div>
                    <span />
                    <div className="grid grid-cols-3 gap-x-1 text-[10px]">
                    <span className="text-right text-muted-foreground tabular-nums break-all">{formatCurrency(calc.subtotalCompra)}</span>
                    <span className="text-right text-muted-foreground tabular-nums break-all">{formatCurrency(calc.subtotalSinIva)}</span>
                    <span className="text-right text-green-500 font-semibold tabular-nums break-all">{formatCurrency(calc.subtotalConIva)}</span>
                    </div>
                    <span />
                  </div>
                </>
              )}

              {dropdownOpen === i && hasQ && dropdownPos && createPortal(
                <div
                  ref={(el) => { portalRef.current = el; }}
                  style={{ position: "fixed", top: dropdownPos.top, bottom: dropdownPos.bottom, left: dropdownPos.left, width: dropdownPos.width, zIndex: 9999 }}
                  className="bg-card border border-border rounded-lg shadow-2xl overflow-hidden max-h-[60vh] overflow-y-auto"
                >
                  {!resultadosAlDia ? (
                    <p className="px-3 py-3 text-sm text-muted-foreground">Buscando...</p>
                  ) : (
                    <>
                      <p className="sticky top-0 z-10 bg-card px-3 py-1 text-[10px] text-muted-foreground border-b border-border">
                        {totalOpciones > opts.length
                          ? `Mostrando ${opts.length} de ${totalOpciones} resultados`
                          : `${totalOpciones} resultado${totalOpciones === 1 ? "" : "s"}`}
                      </p>
                      {opts.length === 0 ? <p className="px-3 py-3 text-sm text-muted-foreground">Sin resultados</p> : opts.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onMouseDown={(e) => { e.preventDefault(); selectProducto(i, String(p.id), p.nombre); }}
                      className="w-full text-left px-3 py-2.5 text-sm hover:bg-muted transition-colors border-b border-border/40 last:border-0"
                    >
                      <span className="block break-words font-medium text-foreground">{p.nombre}</span>
                    </button>
                  ))}
                      {totalOpciones > opts.length && (
                        <p className="border-t border-border px-3 py-2 text-center text-xs text-muted-foreground">
                          Escribe más para acotar la búsqueda.
                        </p>
                      )}
                    </>
                  )}
                </div>,
                document.body
              )}
            </div>
          );
        })}

        {lineas.length < 6 && (
          <button
            onClick={addLinea}
            className="w-full py-2 border border-dashed border-border rounded-lg text-xs text-muted-foreground hover:text-foreground hover:border-green-500 transition-colors flex items-center justify-center gap-1 mt-1"
          >
            <Plus className="w-3 h-3" />
            Agregar producto ({lineas.length}/6)
          </button>
        )}
      </div>

      {/* Grand total */}
      {calcLines.length > 0 && (
        <div className="border-t-2 border-border bg-muted/50 px-4 py-3 flex-shrink-0 rounded-b-2xl">
          <div className="grid grid-cols-3 gap-x-1 sm:hidden">
            <p className="col-span-3 mb-2 text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Gran Total</p>
            <span className="min-w-0 text-right text-[9px] text-muted-foreground">
              P. Compra<span className="mt-1 block break-all text-[10px] font-medium text-foreground">{formatCurrency(grandTotalCompra)}</span>
            </span>
            <span className="min-w-0 text-right text-[9px] text-muted-foreground">
              s/IVA<span className="mt-1 block break-all text-[10px] font-medium text-foreground">{formatCurrency(grandTotalSinIva)}</span>
            </span>
            <span className="min-w-0 text-right text-[9px] text-green-600">
              c/IVA<span className="mt-1 block break-all text-xs font-bold text-green-500">{formatCurrency(grandTotalConIva)}</span>
            </span>
          </div>
          <div className="hidden grid-cols-[minmax(0,1fr)_68px_280px_20px] gap-x-3 items-center sm:grid">
            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Gran Total</p>
            <span />
            <div className="grid grid-cols-3 gap-x-1">
              <span className="text-right text-xs font-medium tabular-nums">{formatCurrency(grandTotalCompra)}</span>
              <span className="text-right text-xs font-medium tabular-nums">{formatCurrency(grandTotalSinIva)}</span>
              <span className="text-right text-sm font-bold text-green-500 tabular-nums">{formatCurrency(grandTotalConIva)}</span>
            </div>
            <span />
          </div>
        </div>
      )}
    </>
  );

  if (topbar) {
    return (
      <div ref={containerRef} className="relative">
                <button
          onClick={() => {
            const nextOpen = !isOpen;
            if (nextOpen) window.dispatchEvent(new CustomEvent("floating-panel-open", { detail: "price" }));
            setIsOpen(nextOpen);
          }}
          aria-label="Consultar precios"
          className="relative flex flex-col items-center justify-center gap-1 w-[50px] h-[59px] lg:w-[67px] lg:h-[67px] rounded-xl hover:bg-muted transition-colors cursor-pointer shrink-0"
        >
          <Calculator className="w-5 h-5 lg:w-6 lg:h-6 text-muted-foreground hover:text-foreground transition-colors" />
          <span className="text-[10px] lg:text-[11px] text-muted-foreground leading-none">Precios</span>
        </button>
        <AnimatePresence>
          {isOpen && (
            <motion.div
              initial={{ opacity: 0, y: -10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.95 }}
              className="absolute right-0 top-full mt-2 w-[min(960px,calc(100vw-2rem))] bg-card border border-border shadow-2xl rounded-2xl flex flex-col z-50 max-sm:fixed max-sm:left-2 max-sm:right-2 max-sm:top-16 max-sm:mt-0 max-sm:w-auto max-sm:max-w-none max-sm:max-h-[calc(100dvh-5rem)] max-sm:z-[100]"
              style={{ maxHeight: "min(600px, calc(100dvh - 5rem))" }}
            >
              {panelContent}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex flex-col items-end">
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            className="mb-4 w-[960px] max-w-[calc(100vw-2rem)] bg-card border border-border shadow-2xl rounded-2xl flex flex-col"
            style={{ maxHeight: "min(600px, calc(100vh - 120px))" }}
          >
            {panelContent}
          </motion.div>
        )}
      </AnimatePresence>
      <div className="relative group/price">
        <button
          onClick={() => {
            const nextOpen = !isOpen;
            if (nextOpen) window.dispatchEvent(new CustomEvent("floating-panel-open", { detail: "price" }));
            setIsOpen(nextOpen);
          }}
          className="w-14 h-14 bg-green-600 text-white rounded-full shadow-xl flex items-center justify-center hover:scale-105 hover:shadow-green-600/30 transition-all duration-200 active:scale-95"
          aria-label="Consultar precios"
        >
          <Calculator className="w-6 h-6" />
        </button>
        <span className="absolute right-16 top-1/2 -translate-y-1/2 bg-card border border-border text-foreground text-xs font-medium px-2.5 py-1 rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover/price:opacity-100 transition-opacity pointer-events-none">
          Consultar Precios
        </span>
      </div>
    </div>
  );
}
