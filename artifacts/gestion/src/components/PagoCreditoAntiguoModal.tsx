import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { formatCurrency, parseNumberCO } from "@/lib/utils";
import { SearchableSelect, type ProductoOpcion } from "@/components/SearchableSelect";
import { ManoObraSelector, calcularDistribucion } from "@/components/ManoObraSelector";

const API = `${import.meta.env.BASE_URL}api`.replace(/\/+$/g, "").replace(/\/+/g, "/");
type Producto = { id: number; nombre: string; codigo: string; marca?: string | null; tipo?: string | null; referencia?: string | null; adicional?: string | null; precioCompra: number; precioVentaSinIva: number };
type Trabajador = { id: number; nombre: string };
type TipoServicio = "Mano de Obra" | "Soldadura" | "Chispeada" | "Pulida";
type Fila = { id: number; tipoFila: "producto" | "manoobra" | "abono"; tipoServicio: TipoServicio | null; productoId: string; nombre: string; marca: string; cantidad: string; precioCompra: string; precioVenta: string; trabajadores: number[]; valoresFijados: Record<number, number> };

function nuevaFila(id: number): Fila { return { id, tipoFila: "producto", tipoServicio: null, productoId: "", nombre: "", marca: "", cantidad: "1", precioCompra: "0", precioVenta: "", trabajadores: [], valoresFijados: {} }; }

export function PagoCreditoAntiguoModal({ fecha, productos, trabajadores, onClose, onSaved }: { fecha: string; productos: Producto[]; trabajadores: Trabajador[]; onClose: () => void; onSaved: (ventas: unknown[]) => void | Promise<void> }) {
  const [referencia, setReferencia] = useState("");
  const [formaPago, setFormaPago] = useState("efectivo");
  const [observacion, setObservacion] = useState("");
  const [filas, setFilas] = useState<Fila[]>([nuevaFila(1)]);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  const opcionesProducto: ProductoOpcion[] = productos.map((producto) => ({
    id: String(producto.id),
    nombre: producto.nombre,
    codigo: producto.codigo,
    marca: producto.marca || undefined,
    tipo: producto.tipo || undefined,
    referencia: producto.referencia || undefined,
    adicional: producto.adicional || undefined,
    precioCompra: producto.precioCompra,
    precioVenta: producto.precioVentaSinIva,
  }));

  const actualizar = (id: number, cambios: Partial<Fila>) => setFilas((actuales) => actuales.map((fila) => fila.id === id ? { ...fila, ...cambios } : fila));
  const totalFactura = filas.reduce(
    (total, fila) =>
      total + parseNumberCO(fila.cantidad) * parseNumberCO(fila.precioVenta),
    0,
  );
  const seleccionarProducto = (fila: Fila, productoId: string) => {
    const producto = productos.find((item) => String(item.id) === productoId);
    const esAbono = fila.tipoFila === "abono";
    actualizar(fila.id, producto
      ? {
          productoId,
          tipoFila: esAbono ? "abono" : "producto",
          tipoServicio: null,
          nombre: producto.nombre,
          marca: esAbono ? "" : producto.marca || "",
          precioCompra: esAbono ? "0" : String(producto.precioCompra),
          precioVenta: esAbono ? "" : String(producto.precioVentaSinIva),
          trabajadores: [],
          valoresFijados: {},
        }
      : { productoId: "", nombre: "", marca: "", precioCompra: "0", precioVenta: "" });
  };
  const seleccionarServicio = (fila: Fila, tipoServicio: TipoServicio | null) => {
    actualizar(fila.id, {
      tipoFila: tipoServicio ? "manoobra" : "producto",
      tipoServicio,
      productoId: "",
      nombre: tipoServicio || "",
      marca: "",
      precioCompra: "0",
      precioVenta: "",
      trabajadores: [],
      valoresFijados: {},
    });
  };
  const seleccionarAbono = (fila: Fila) => actualizar(fila.id, {
    tipoFila: "abono",
    tipoServicio: null,
    productoId: "",
    nombre: "",
    marca: "",
    cantidad: "1",
    precioCompra: "0",
    precioVenta: "",
    trabajadores: [],
    valoresFijados: {},
  });
  const guardar = async () => {
    setError("");
    if (!referencia.trim()) { setError("Ingresa la referencia del crédito antiguo."); return; }
    if (filas.some((fila) => !fila.nombre.trim() || !fila.precioVenta.trim() || parseNumberCO(fila.cantidad) <= 0)) { setError("Completa producto, cantidad y precio de venta en todas las filas."); return; }
    if (filas.some((fila) => fila.tipoFila === "abono" && (!fila.productoId || parseNumberCO(fila.precioVenta) <= 0))) { setError("Selecciona el producto y un valor mayor que cero para cada abono parcial."); return; }
    if (filas.some((fila) => fila.tipoServicio && fila.trabajadores.length === 0)) { setError("Selecciona al menos un empleado para cada servicio."); return; }
    if (filas.some((fila) => fila.tipoFila === "manoobra" && fila.trabajadores.reduce((suma, id) => suma + (fila.valoresFijados[id] || 0), 0) > Math.round(parseNumberCO(fila.cantidad) * parseNumberCO(fila.precioVenta)))) { setError("Los valores asignados a los empleados no pueden superar el total de la mano de obra."); return; }
    setGuardando(true);
    try {
      const items = filas.map((fila) => {
        const cantidad = fila.tipoFila === "abono" ? 1 : parseNumberCO(fila.cantidad);
        const precioVenta = parseNumberCO(fila.precioVenta);
        const precioVentaTotal = cantidad * precioVenta;
        const distribuciones = fila.tipoFila === "manoobra"
          ? calcularDistribucion(precioVentaTotal, fila.trabajadores, fila.valoresFijados).map((distribucion) => ({
              trabajadorId: distribucion.trabajadorId,
              trabajadorNombre: trabajadores.find((trabajador) => trabajador.id === distribucion.trabajadorId)?.nombre || `Trabajador ${distribucion.trabajadorId}`,
              valor: distribucion.valor,
            }))
          : [];
        const nombreProducto = fila.tipoFila === "abono"
          ? `Abono A: ${fila.nombre.trim()}`
          : fila.nombre.trim();

        return {
          fecha,
          referencia: referencia.trim(),
          tipoLinea: fila.tipoFila === "abono" ? "credito" : fila.tipoFila === "manoobra" ? "manoobra" : "venta",
          productoId: fila.tipoFila === "producto" ? Number(fila.productoId) || undefined : undefined,
          productoNombre: nombreProducto,
          productoCodigo: fila.tipoFila === "producto" ? productos.find((producto) => String(producto.id) === fila.productoId)?.codigo : undefined,
          productoMarca: fila.tipoFila === "manoobra"
            ? distribuciones.map((distribucion) => `${distribucion.trabajadorNombre.toUpperCase()}(${Math.round(distribucion.valor / 1000)})`).join("")
            : fila.tipoFila === "producto" ? fila.marca : undefined,
          cantidad,
          precioCompraUnidad: fila.tipoFila === "producto" ? parseNumberCO(fila.precioCompra) : 0,
          precioVentaUnidad: precioVenta,
          precioVentaTotal,
          beneficio: fila.tipoFila === "manoobra"
            ? precioVentaTotal
            : fila.tipoFila === "abono"
              ? 0
              : (precioVenta - parseNumberCO(fila.precioCompra)) * cantidad,
          descripcion: fila.tipoFila === "manoobra"
            ? [
                ...distribuciones.map((distribucion) => `${distribucion.trabajadorNombre}: ${formatCurrency(distribucion.valor)}`),
                observacion.trim(),
              ].filter(Boolean).join(" | ")
            : fila.tipoFila === "abono"
              ? observacion.trim() || `Abono parcial a ${fila.nombre.trim()}`
              : observacion.trim() || "Pago de crédito antiguo",
          formaPago,
          ...(fila.tipoFila === "manoobra" ? { distribuciones } : {}),
        };
      });
      const response = await fetch(`${API}/ventas/lote-pago-antiguo`, { method: "POST", headers: { "Content-Type": "application/json", "X-Operation-Id": crypto.randomUUID() }, body: JSON.stringify({ items }) });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "No se pudo guardar el lote");
      const resultado = await response.json();
      await onSaved(Array.isArray(resultado) ? resultado : []);
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo guardar"); }
    finally { setGuardando(false); }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-2 backdrop-blur-sm sm:p-4">
      <div className="max-h-[96dvh] w-full max-w-6xl space-y-4 overflow-y-auto rounded-2xl border border-border bg-card p-3 shadow-2xl sm:max-h-[92vh] sm:p-6" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold sm:text-lg">Registrar pago de crédito antiguo</h2>
            <p className="text-xs text-muted-foreground">Se agrega a Ventas Diarias y no modifica el inventario.</p>
          </div>
          <button onClick={onClose} title="Cerrar" className="shrink-0 rounded-lg p-1.5 hover:bg-muted"><X className="h-5 w-5" /></button>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm">Referencia<input value={referencia} onChange={(e) => setReferencia(e.target.value)} placeholder="No. crédito o remisión" className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2" /></label>
          <label className="text-sm">Forma de pago<select value={formaPago} onChange={(e) => setFormaPago(e.target.value)} className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2"><option value="efectivo">Efectivo</option><option value="cuenta_ernesto">Cuenta Ernesto</option><option value="cuenta_olga">Cuenta Olga</option><option value="cuenta_juan">Cuenta Juan</option></select></label>
          <label className="text-sm">Observación (opcional)<input value={observacion} onChange={(e) => setObservacion(e.target.value)} className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2" /></label>
        </div>
        <div className="overflow-x-auto">
          <table className="mobile-card-table w-full min-w-[900px] text-sm">
            <thead><tr className="bg-muted text-left"><th className="p-2">Tipo / producto</th><th className="p-2">Marca / empleados</th><th className="p-2">Cantidad</th><th className="p-2">P. compra</th><th className="p-2">P. venta</th><th className="p-2">Total</th><th className="p-2" /></tr></thead>
            <tbody>{filas.map((fila) => (
              <tr key={fila.id} className={`border-t border-border align-top ${fila.tipoFila === "manoobra" ? "row-manoobra" : fila.tipoFila === "abono" ? "row-credito" : ""}`}>
                <td data-label="Tipo / producto" className="p-2"><select value={fila.tipoFila === "abono" ? "abono" : fila.tipoServicio || ""} onChange={(e) => e.target.value === "abono" ? seleccionarAbono(fila) : seleccionarServicio(fila, (e.target.value || null) as TipoServicio | null)} className="w-full rounded-lg border border-yellow-500/50 bg-background px-2 py-1.5 text-xs"><option value="">Producto de inventario</option><option value="Mano de Obra">Mano de Obra</option><option value="Soldadura">Soldadura</option><option value="Chispeada">Chispeada</option><option value="Pulida">Pulida</option><option value="abono">Abono parcial a producto</option></select>{fila.tipoFila === "manoobra" ? <input value={fila.nombre} onChange={(e) => actualizar(fila.id, { nombre: e.target.value })} placeholder="Concepto del servicio" className="mt-1 w-full rounded-lg border border-border bg-background px-2 py-1.5" /> : <><SearchableSelect opciones={opcionesProducto} value={fila.productoId} onChange={(id) => seleccionarProducto(fila, id)} placeholder="Buscar producto..." />{fila.tipoFila === "abono" && <span className="mt-1 block text-xs text-blue-400">Abono parcial para este producto</span>}</>}</td>
                <td data-label="Marca / empleados" className="p-2">{fila.tipoFila === "manoobra" ? <ManoObraSelector trabajadores={trabajadores} total={parseNumberCO(fila.cantidad) * parseNumberCO(fila.precioVenta)} seleccionados={fila.trabajadores} fijados={fila.valoresFijados} onChangeSeleccionados={(ids) => actualizar(fila.id, { trabajadores: ids })} onChangeFijados={(valoresFijados) => actualizar(fila.id, { valoresFijados })} searchable recentKey="trabajadores-recientes" /> : fila.tipoFila === "abono" ? <span className="text-xs font-medium text-blue-400">Abono</span> : <input value={fila.marca} onChange={(e) => actualizar(fila.id, { marca: e.target.value })} placeholder="Marca" className="w-full max-w-28 rounded-lg border border-border bg-background px-2 py-1.5" />}</td>
                <td data-label="Cantidad" className="p-2"><input value={fila.tipoFila === "abono" ? "1" : fila.cantidad} disabled={fila.tipoFila === "abono"} onChange={(e) => actualizar(fila.id, { cantidad: e.target.value })} className="w-full max-w-20 rounded-lg border border-border bg-background px-2 py-1.5 disabled:opacity-60" /></td>
                <td data-label="P. compra" className="p-2">{fila.tipoFila === "producto" ? <input value={fila.precioCompra} onChange={(e) => actualizar(fila.id, { precioCompra: e.target.value })} className="w-full max-w-28 rounded-lg border border-border bg-background px-2 py-1.5" /> : "—"}</td>
                <td data-label={fila.tipoFila === "abono" ? "Valor abono" : "P. venta"} className="p-2">{fila.tipoFila === "abono" && <span className="mb-1 block text-xs text-muted-foreground">Valor abono</span>}<input value={fila.precioVenta} onChange={(e) => actualizar(fila.id, { precioVenta: e.target.value })} placeholder={fila.tipoFila === "abono" ? "Valor" : ""} className="w-full max-w-28 rounded-lg border border-border bg-background px-2 py-1.5" /></td>
                <td data-label="Total" className="p-2 font-semibold">{formatCurrency(parseNumberCO(fila.cantidad) * parseNumberCO(fila.precioVenta))}</td>
                <td data-label="Acciones" className="p-2"><button onClick={() => setFilas((actuales) => actuales.length > 1 ? actuales.filter((item) => item.id !== fila.id) : actuales)} title="Eliminar fila"><Trash2 className="h-4 w-4 text-destructive" /></button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <button onClick={() => setFilas((actuales) => [...actuales, nuevaFila(Date.now())])} className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm"><Plus className="h-4 w-4" /> Agregar fila</button>
        <div className="flex items-center justify-between rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
          <span className="font-semibold">Total de la factura</span>
          <span className="text-lg font-bold text-primary">{formatCurrency(totalFactura)}</span>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button onClick={onClose} className="rounded-lg bg-muted px-4 py-2">Cancelar</button>
          <button onClick={() => void guardar()} disabled={guardando} className="rounded-lg bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50">{guardando ? "Guardando..." : "Guardar pagos"}</button>
        </div>
      </div>
    </div>
  );
}
