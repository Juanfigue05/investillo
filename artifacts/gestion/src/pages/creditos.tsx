import { type CSSProperties, Fragment, useState, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Layout } from "@/components/Layout";
import {
  getGetInventarioQueryKey,
  getGetTrabajadoresQueryKey,
  getGetClientesQueryKey,
  useGetCreditos,
  useCrearCredito,
  useActualizarCredito,
  useEliminarCredito,
  useAbonarCredito,
  useEliminarAbonoCredito,
  useEditarAbonoCredito,
  useGetInventario,
  useGetTrabajadores,
  useGetClientes,
  type Credito,
} from "@workspace/api-client-react";
import {
  diasVencidos,
  fechaHoyColombia,
  formatearMora,
  formatCurrency,
  formatCurrencyDecimal,
  parseNumberCO,
  formatTelefono,
} from "@/lib/utils";
import {
  buscarCreditoDuplicadoPorReferencia,
  coincideBusquedaCredito,
} from "@/lib/credito-busqueda";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, arrayMove, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { calculatePaymentAllocations, getMaximumPayment, getPaymentLineCoverage, orderAllocationsByCreditLines, readDailyIvaPreference, selectPaymentLinesForAmount } from "@workspace/api-zod";
import {
  Plus,
  Trash2,
  X,
  Pencil,
  Search,
  ChevronDown,
  ChevronUp,
  Clock,
  Printer,
  GripVertical,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ManoObraSelector,
  calcularDistribucion,
} from "@/components/ManoObraSelector";
import {
  encolarOperacion,
  esFalloDeRed,
  obtenerIdOperacionOffline,
} from "@/lib/offline-db";
import { toast } from "@/hooks/use-toast";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import {
  SearchableSelect,
  type ProductoOpcion,
} from "@/components/SearchableSelect";
const API = `${import.meta.env.BASE_URL}api`
  .replace(/\/+/g, "/")
  .replace(/\/$/, "");

const TIPO = "credito";
const MO_NOMBRE = "Mano de Obra";
const TIPOS_SERVICIO = [MO_NOMBRE, "Soldadura", "Pulida", "Chispeada", "Tensionada", "Prensa"];
const IVA_NOMBRE = "IVA (19%)";
const SPECIAL_EXTERNO = "__externo__";

function FilaCreditoSortable({ credito }: { credito: Credito }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: credito.id });
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: "relative",
    zIndex: isDragging ? 10 : "auto",
  };
  const ultimoAbono = credito.abonos?.[0];
  const fechaAbono = ultimoAbono
    ? new Date(`${String(ultimoAbono.fecha).slice(0, 10)}T12:00:00`).toLocaleDateString("es-CO")
    : "—";

  return (
    <tr ref={setNodeRef} style={style} className="border-b border-border">
      <td data-label="Fecha" className="whitespace-nowrap p-2">
        <span className="inline-flex items-center gap-2">
          <button
            type="button"
            aria-label="Arrastrar para cambiar el orden"
            className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-4 w-4" />
          </button>
          {new Date(`${String(credito.fechaFactura).slice(0, 10)}T12:00:00`).toLocaleDateString("es-CO")}
        </span>
      </td>
      <td data-label="Vehículo" className="p-2">{credito.placaVehiculo || "—"}</td>
      <td data-label="Cliente" className="p-2">{credito.nombreCliente}</td>
      <td data-label="Teléfono" className="p-2">{formatTelefono(credito.telefonoCliente) || "—"}</td>
      <td data-label="Factura" className="p-2">{credito.concepto || "—"}</td>
      <td data-label="Total deuda" className="whitespace-nowrap p-2 text-right">$ {credito.valorCredito.toLocaleString("es-CO")}</td>
      <td data-label="Abono" className="whitespace-nowrap p-2 text-right">
        {credito.valorAbonado > 0 ? `$ ${credito.valorAbonado.toLocaleString("es-CO")}` : "—"}
      </td>
      <td data-label="Fecha abono" className="whitespace-nowrap p-2">{fechaAbono}</td>
      <td data-label="Restante" className="whitespace-nowrap p-2 text-right">$ {credito.valorRestante.toLocaleString("es-CO")}</td>
    </tr>
  );
}

function agregarFilaOptimista(
  queryClient: any,
  queryKey: readonly unknown[],
  fila: any,
) {
  const idTemporal = -Date.now() - Math.random();
  queryClient.setQueryData(queryKey, (old: any[] = []) => [
    ...(old || []),
    { id: idTemporal, ...fila, _pendiente: true },
  ]);
}

interface ServicioCreditoState {
  id?: number;
  lineaId?: number;
  tipo: string;
  valor: string;
  trabajadores: number[];
  fijados: Record<number, number>;
  marca: string;
  valorAbonado?: number;
  pagoCompletoAlEditar?: boolean;
  valorOriginal?: string;
}

function nuevoServicio(tipo = MO_NOMBRE): ServicioCreditoState {
  return { tipo, valor: "", trabajadores: [], fijados: {}, marca: "" };
}

interface LineaInput {
  id: number;
  productoId?: number | null;
  productoCodigo?: string | null;
  cantidad: string;
  productoNombre: string;
  marca: string;
  precioVenta: string;
  precioCompra: string;
  valorAbonado?: number;
  cantidadOriginal?: number;
  precioVentaOriginal?: number;
  pagoCompletoAlEditar?: boolean;
  stockActual?: number | null;
  stockMinimo?: number | null;
}

const emptyForm = {
  fechaFactura: fechaHoyColombia(),
  concepto: "",
  placaVehiculo: "",
  nombreCliente: "",
  telefonoCliente: "",
  valorAbonado: "0",
  abonoInicialRef: "",
  abonoInicialFormaPago: "efectivo",
  descripcion: "",
};

export default function Creditos() {
  const { data: creditos, isLoading } = useGetCreditos({ tipo: TIPO });
  const queryClient = useQueryClient();

  const printMenuRef = useRef<HTMLDivElement>(null);
  const [printMenu, setPrintMenu] = useState(false);
  const [fechaTabla, setFechaTabla] = useState(fechaHoyColombia());
  const [ordenLocal, setOrdenLocal] = useState<Credito[] | null>(null);
  const sensores = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handlePrintWithOrientation = (
    orientation: "portrait" | "landscape",
  ) => {
    const prev = document.getElementById("__print_page_size");
    if (prev) prev.remove();
    const s = document.createElement("style");
    s.id = "__print_page_size";
    s.textContent = `@page { size: ${orientation}; }`;
    document.head.appendChild(s);
    document.documentElement.classList.add("printing-creditos");
    const limpiarImpresion = () => {
      document.documentElement.classList.remove("printing-creditos");
      s.remove();
    };
    window.addEventListener("afterprint", limpiarImpresion, { once: true });
    setPrintMenu(false);
    requestAnimationFrame(() => window.print());
  };

  const [confirmarCancelarPago, setConfirmarCancelarPago] = useState<{
    creditoId: number;
    abonoId: number;
    monto: number;
    fecha: string;
  } | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const { data: productos } = useGetInventario({ query: { queryKey: getGetInventarioQueryKey(), enabled: showForm } });
  const { data: trabajadores } = useGetTrabajadores({ query: { queryKey: getGetTrabajadoresQueryKey(), enabled: showForm } });
  const { data: clientes } = useGetClientes({}, { query: { queryKey: getGetClientesQueryKey({}), enabled: showForm } });
  const [form, setForm] = useState({ ...emptyForm });
  const [lineas, setLineas] = useState<LineaInput[]>([
    {
      id: -1,
      cantidad: "1",
      productoNombre: "",
      marca: "",
      precioVenta: "",
      precioCompra: "0",
    },
  ]);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [showPay, setShowPay] = useState<number | null>(null);
  const [abono, setAbono] = useState("");
  const [abonoFecha, setAbonoFecha] = useState(fechaHoyColombia());
  const [abonoRef, setAbonoRef] = useState("");
  const [abonoFormaPago, setAbonoFormaPago] = useState("efectivo");
  const [lineasSeleccionadas, setLineasSeleccionadas] = useState<number[]>([]);
  const [busqueda, setBusqueda] = useState("");
  const [filtroDesde, setFiltroDesde] = useState("");
  const [filtroHasta, setFiltroHasta] = useState("");
  const [filtroPlaca, setFiltroPlaca] = useState("");
  const [filtroFechaExacta, setFiltroFechaExacta] = useState("");
  const [filtroMes, setFiltroMes] = useState("");
  const [filtroMora, setFiltroMora] = useState("");
  const [filtroValor, setFiltroValor] = useState("");
  const [filtroValorModo, setFiltroValorModo] = useState<
    "menorIgual" | "igual" | "hasta20"
  >("menorIgual");
  const [expandedAbonos, setExpandedAbonos] = useState<Set<number>>(new Set());
  const [servicios, setServicios] = useState<ServicioCreditoState[]>([]);
  const [aplicaIva, setAplicaIva] = useState(false);
  const [ivaLinea, setIvaLinea] = useState<{
    id?: number;
    valorAbonado?: number;
  }>({});
  const [editingHasAbonos, setEditingHasAbonos] = useState(false);
  // null = nuevo abono, number = editando este abonoId
  const [editingAbonoId, setEditingAbonoId] = useState<number | null>(null);

  const crearMutation = useCrearCredito();
  const actualizarMutation = useActualizarCredito();
  const eliminarMutation = useEliminarCredito();
  const abonarMutation = useAbonarCredito();
  const eliminarAbonoMutation = useEliminarAbonoCredito();
  const editarAbonoMutation = useEditarAbonoCredito();

  const addLinea = () =>
    setLineas((prev) => [
      ...prev,
      {
        id: -Date.now(),
        cantidad: "1",
        productoNombre: "",
        marca: "",
        precioVenta: "",
        precioCompra: "0",
      },
    ]);
  const addProductoExterno = () =>
    setLineas((prev) => [
      ...prev,
      {
        id: -Date.now(),
        cantidad: "1",
        productoCodigo: SPECIAL_EXTERNO,
        productoNombre: "",
        marca: "X",
        precioVenta: "",
        precioCompra: "0",
      },
    ]);
  const removeLinea = (id: number) => {
    if (lineas.length > 1) setLineas((prev) => prev.filter((l) => l.id !== id));
  };
  const updateLinea = (id: number, field: keyof LineaInput, value: string) =>
    setLineas((prev) =>
      prev.map((l) => (l.id === id ? { ...l, [field]: value } : l)),
    );

  const handleProductoSelect = (lineaId: number, prodId: string) => {
    if (prodId === SPECIAL_EXTERNO) {
      setLineas((prev) => prev.map((l) => l.id === lineaId ? {
        ...l, productoId: undefined, productoCodigo: SPECIAL_EXTERNO, productoNombre: "", marca: "X", stockActual: null, stockMinimo: null,
      } : l));
      return;
    }
    const prod = productos?.find((p) => String(p.id) === prodId);
    if (prod) {
      const stock = parseFloat(String(prod.stockActual ?? 0)) || 0;
      const minimo = parseFloat(String(prod.stockMinimo ?? 0)) || 0;
      setLineas((prev) =>
        prev.map((l) => {
          if (l.id !== lineaId) return l;
          const esLinueva = l.id < 0; // id negativo = línea nueva, no guardada en BD
          return {
            ...l,
            productoId: prod.id,
            productoCodigo: prod.codigo,
            productoNombre: prod.nombre,
            marca: prod.marca || "",
            stockActual: stock,
            stockMinimo: minimo,
            // Solo auto-llenar precios en líneas nuevas; las guardadas mantienen su precio
            ...(esLinueva
              ? {
                  precioVenta: String(prod.tieneIva ? prod.precioVentaConIva : prod.precioVentaSinIva),
                  precioCompra: String(prod.precioCompra),
                }
              : {}),
          };
        }),
      );
    } else {
      // Clear stock alert if product name doesn't match any product
      setLineas((prev) =>
        prev.map((l) =>
          l.id !== lineaId ? l : { ...l, stockActual: null, stockMinimo: null },
        ),
      );
    }
  };

  const totalLineas = lineas.reduce(
    (sum, l) =>
      sum + (parseFloat(l.cantidad) || 0) * parseNumberCO(l.precioVenta),
    0,
  );
  const totalAbonados =
    lineas.reduce((total, linea) => total + (linea.valorAbonado ?? 0), 0) +
    servicios.reduce((total, servicio) => total + (servicio.valorAbonado ?? 0), 0) +
    (ivaLinea.valorAbonado ?? 0);
  const showSaldoPorLinea = editingId !== null && totalAbonados > 0;
  const handleClienteSelect = (nombre: string) => {
    const cliente = clientes?.find((c) => c.nombre === nombre);
    if (cliente) {
      const vehiculos = (cliente as any).vehiculos ?? [];
      const telefonoJunto = [cliente.telefono, (cliente as any).telefono2]
        .filter(Boolean)
        .map((t) => formatTelefono(t as string))
        .join(" - ");
      setForm((prev) => ({
        ...prev,
        nombreCliente: cliente.nombre,
        telefonoCliente: telefonoJunto || prev.telefonoCliente,
        placaVehiculo:
          vehiculos.length === 1 ? vehiculos[0].placa : prev.placaVehiculo,
      }));
    } else {
      setForm((prev) => ({ ...prev, nombreCliente: nombre }));
    }
  };

  const serviciosTotal = servicios.reduce(
    (total, servicio) => total + (parseFloat(servicio.valor) || 0),
    0,
  );
  const baseTotal = totalLineas + serviciosTotal;
  const ivaValor = aplicaIva ? Math.round(baseTotal * 0.19) : 0;
  const totalFinal = baseTotal + ivaValor;
  const referenciasRecientes = useMemo(() => {
    const registros = (creditos as any[] | undefined) ?? [];
    return [...new Set(
      [...registros]
        .sort((a, b) => String(b.fechaFactura || "").localeCompare(String(a.fechaFactura || "")))
        .map((credito) => String(credito.concepto || "").trim())
        .filter(Boolean),
    )].slice(0, 8);
  }, [creditos]);
  const placasRecientes = useMemo(() => {
    const registros = (creditos as any[] | undefined) ?? [];
    return [...new Set(
      registros
        .map((credito) => String(credito.placaVehiculo || "").trim())
        .filter(Boolean),
    )].slice(0, 8);
  }, [creditos]);

  const agregarServicio = () =>
    setServicios((prev) => [
      ...prev,
      nuevoServicio(TIPOS_SERVICIO.find((tipo) => !prev.some((servicio) => servicio.tipo === tipo)) || MO_NOMBRE),
    ]);

  const openNew = () => {
    setEditingId(null);
    setShowForm(true);
    setForm({ ...emptyForm });
    setLineas([
      {
        id: -Date.now(),
        cantidad: "1",
        productoNombre: "",
        marca: "",
        precioVenta: "",
        precioCompra: "0",
      },
    ]);
    setServicios([]);
    setAplicaIva(false);
    setIvaLinea({});
    setEditingHasAbonos(false);
    setFormErrors([]);
  };

  const openEdit = (c: any) => {
    setEditingId(c.id);
    setShowForm(true);
    setEditingHasAbonos((c.abonos?.length ?? 0) > 0);
    setForm({
      fechaFactura: c.fechaFactura,
      concepto: c.concepto || "",
      placaVehiculo: c.placaVehiculo || "",
      nombreCliente: c.nombreCliente,
      telefonoCliente: c.telefonoCliente || "",
      valorAbonado: String(c.valorAbonado || 0),
      abonoInicialRef: "",
      abonoInicialFormaPago: "efectivo",
      descripcion: c.descripcion || "",
    });
    const serviceLines = c.lineas.filter(
      (l: any) => !l.productoId && l.productoCodigo !== SPECIAL_EXTERNO && TIPOS_SERVICIO.includes(l.productoNombre),
    );
    const ivaLine = c.lineas.find((l: any) => l.productoNombre === IVA_NOMBRE);
    const prodLines = c.lineas.filter(
      (l: any) => !serviceLines.includes(l) && l !== ivaLine,
    );
    const serviciosGuardados = Array.isArray(c.servicios)
      ? c.servicios
      : c.manoObra
        ? [{ ...c.manoObra, tipo: MO_NOMBRE }]
        : [];
    const lineasServicioUsadas = new Set<number>();
    setServicios(serviciosGuardados.map((servicio: any) => {
      const linea = serviceLines.find(
        (actual: any) => actual.productoNombre === servicio.tipo && !lineasServicioUsadas.has(actual.id),
      );
      if (linea) lineasServicioUsadas.add(linea.id);
      return {
        id: servicio.id,
        lineaId: linea?.id,
        tipo: servicio.tipo || MO_NOMBRE,
        valor: String(linea?.precioVenta ?? servicio.valor),
        trabajadores: (servicio.trabajadores || []).map((trabajador: any) => trabajador.id),
        fijados: Object.fromEntries((servicio.trabajadores || []).map((trabajador: any) => [trabajador.id, trabajador.valor])),
        marca: linea?.productoMarca || "",
        valorAbonado: linea?.valorAbonado,
        valorOriginal: linea ? String(linea.precioVenta) : undefined,
        pagoCompletoAlEditar: Boolean(
          linea &&
          linea.valorAbonado > 0 &&
          linea.valorAbonado >= linea.cantidad * linea.precioVenta - 0.01,
        ),
      };
    }));
    setAplicaIva(!!ivaLine);
    setIvaLinea(
      ivaLine ? { id: ivaLine.id, valorAbonado: ivaLine.valorAbonado } : {},
    );
    setLineas(
      prodLines.length
        ? prodLines.map((l: any) => ({
            id: l.id,
            productoId: l.productoId,
            productoCodigo: l.productoCodigo,
            cantidad: String(l.cantidad),
            productoNombre: l.productoNombre,
            marca: l.productoMarca || "",
            precioVenta: String(l.precioVenta),
            precioCompra: String(l.precioCompra || 0),
            valorAbonado: l.valorAbonado,
            cantidadOriginal: l.cantidad,
            precioVentaOriginal: l.precioVenta,
            pagoCompletoAlEditar: l.valorAbonado > 0 && l.valorAbonado >= l.cantidad * l.precioVenta - 0.01,
          }))
        : [
            {
              id: -Date.now(),
              cantidad: "1",
              productoNombre: "",
              marca: "",
              precioVenta: "",
              precioCompra: "0",
            },
          ],
    );
    setFormErrors([]);
  };

  const handleGuardar = () => {
    const errors: string[] = [];
    if (!form.concepto.trim())
      errors.push("El concepto / No. Remisión es obligatorio");
    if (!form.nombreCliente.trim())
      errors.push("El nombre del cliente es obligatorio");
    if (!form.fechaFactura) errors.push("La fecha es obligatoria");
    const abonoInicialIngresado = Number(form.valorAbonado || 0);
    if (!Number.isFinite(abonoInicialIngresado) || abonoInicialIngresado < 0)
      errors.push("El abono inicial debe ser un valor válido y no negativo");
    if (!editingId && abonoInicialIngresado > totalFinal + 0.000001)
      errors.push(`El abono inicial no puede superar el valor del crédito (${formatCurrency(totalFinal)})`);
    if (baseTotal <= 0) errors.push("Agrega al menos un producto con precio");
    for (const linea of lineas) {
      const totalLinea = (parseFloat(linea.cantidad) || 0) * parseNumberCO(linea.precioVenta);
      const abonadoLinea = linea.valorAbonado ?? 0;
      if (abonadoLinea > 0 && totalLinea + 0.01 < abonadoLinea) {
        errors.push(`${linea.productoNombre}: el total no puede quedar por debajo de lo ya abonado (${formatCurrency(abonadoLinea)}).`);
      }
      if (linea.pagoCompletoAlEditar) {
        if ((parseFloat(linea.cantidad) || 0) !== (linea.cantidadOriginal ?? 0)) {
          errors.push(`${linea.productoNombre}: no se puede cambiar la cantidad de un producto totalmente pagado.`);
        }
        if (parseNumberCO(linea.precioVenta) !== (linea.precioVentaOriginal ?? parseNumberCO(linea.precioVenta))) {
          errors.push(`${linea.productoNombre}: no se puede cambiar el precio de un producto totalmente pagado.`);
        }
      }
    }
    for (const servicio of servicios) {
      const valorServicio = parseNumberCO(servicio.valor);
      const abonadoServicio = servicio.valorAbonado ?? 0;
      if (abonadoServicio > 0 && valorServicio + 0.01 < abonadoServicio) {
        errors.push(`${servicio.tipo}: el valor no puede quedar por debajo de lo ya abonado (${formatCurrency(abonadoServicio)}).`);
      }
      if (servicio.pagoCompletoAlEditar && valorServicio + 0.01 < abonadoServicio) {
        errors.push(`${servicio.tipo}: no se puede reducir el valor de un servicio totalmente pagado.`);
      }
      if (servicio.pagoCompletoAlEditar && servicio.valorOriginal !== undefined
        && Math.round(valorServicio * 100) !== Math.round(parseNumberCO(servicio.valorOriginal) * 100)) {
        errors.push(`${servicio.tipo}: no se puede cambiar el valor de un servicio totalmente pagado.`);
      }
    }
    for (const servicio of servicios) {
      if ((parseFloat(servicio.valor) || 0) > 0 && servicio.trabajadores.length === 0) {
        errors.push(`Selecciona los trabajadores para ${servicio.tipo}`);
      }
    }
    if (errors.length) {
      setFormErrors(errors);
      return;
    }
    setFormErrors([]);

    // Advertir si alguna línea tiene precioVenta < precioCompra
    const lineasConPerdida = lineas.filter((l) => {
      const pv = parseNumberCO(l.precioVenta);
      const pc = parseNumberCO(l.precioCompra);
      return l.productoNombre.trim() && pv > 0 && pc > 0 && pv < pc;
    });
    if (lineasConPerdida.length > 0) {
      const detalle = lineasConPerdida
        .map(
          (l) =>
            `• ${l.productoNombre} (venta: $${l.precioVenta}, compra: $${l.precioCompra})`,
        )
        .join("\n");
      const ok = window.confirm(
        `⚠️ Las siguientes líneas tienen precio de venta menor al de compra:\n\n${detalle}\n\n¿Deseas continuar de todas formas?`,
      );
      if (!ok) return;
    }

    const posibleDuplicado = buscarCreditoDuplicadoPorReferencia(
      (creditos as any[] | undefined) ?? [],
      form.concepto,
      form.nombreCliente,
      totalFinal,
      editingId,
      TIPO,
    );
    const lineasConStockInsuficiente = lineas.filter((linea) =>
      typeof linea.stockActual === "number" &&
      (parseFloat(linea.cantidad) || 0) > linea.stockActual,
    );
    const alertasAntesDeGuardar: string[] = [];
    if (posibleDuplicado) {
      const existente = posibleDuplicado.credito;
      const mismoValor =
        Math.round(Number(existente.valorCredito) * 100) === Math.round(totalFinal * 100);
      alertasAntesDeGuardar.push(
        `${posibleDuplicado.tipo === "exacta" ? "Ya existe otro crédito" : "Posible coincidencia"}: ${existente.concepto} para ${existente.nombreCliente}, por ${formatCurrency(existente.valorCredito)}${mismoValor ? " (mismo valor)" : ""}. ¿Deseas registrar otra factura con este concepto?`,
      );
    }
    if (lineasConStockInsuficiente.length > 0) {
      alertasAntesDeGuardar.push(
        ...lineasConStockInsuficiente.map((linea) =>
          `${linea.productoNombre}: se solicitan ${linea.cantidad} y hay ${linea.stockActual} en inventario.`,
        ),
      );
    }
    if (alertasAntesDeGuardar.length > 0 && !window.confirm(
      `Revisa estas alertas antes de guardar:\n\n${alertasAntesDeGuardar.map((alerta) => `• ${alerta}`).join("\n")}\n\nPuedes continuar si es correcto. ¿Deseas guardar de todas formas?`,
    )) return;

    type PendingLinea = {
      id?: number;
      productoId?: number | null;
      productoCodigo?: string | null;
      cantidad: number;
      productoNombre: string;
      productoMarca?: string;
      precioVenta: number;
      precioCompra: number;
      total: number;
      prevAbonado: number;
    };
    const allLineas: PendingLinea[] = lineas
      .filter((l) => l.productoNombre.trim() && parseNumberCO(l.precioVenta) > 0)
      .map((l) => ({
        id: l.id > 0 ? l.id : undefined,
        productoId: l.productoId,
        productoCodigo: l.productoCodigo,
        cantidad: parseFloat(l.cantidad) || 0,
        productoNombre: l.productoNombre,
        productoMarca: l.marca || undefined,
        precioVenta: parseNumberCO(l.precioVenta),
        precioCompra: parseNumberCO(l.precioCompra),
        total: (parseFloat(l.cantidad) || 0) * parseNumberCO(l.precioVenta),
        prevAbonado: l.valorAbonado || 0,
      }));
    for (const servicio of servicios) {
      const valor = parseFloat(servicio.valor) || 0;
      if (valor <= 0) continue;
      const nombresTrabajadores = servicio.trabajadores
        .map((id) => trabajadores?.find((trabajador) => trabajador.id === id)?.nombre || `T${id}`)
        .join(", ");
      allLineas.push({
        id: servicio.lineaId,
        cantidad: 1,
        productoNombre: servicio.tipo,
        productoMarca: nombresTrabajadores || servicio.marca || undefined,
        precioVenta: valor,
        precioCompra: 0,
        total: valor,
        prevAbonado: servicio.valorAbonado || 0,
      });
    }
    if (aplicaIva && ivaValor > 0) {
      allLineas.push({
        id: ivaLinea.id,
        cantidad: 1,
        productoNombre: IVA_NOMBRE,
        precioVenta: ivaValor,
        precioCompra: 0,
        total: ivaValor,
        prevAbonado: ivaLinea.valorAbonado || 0,
      });
    }

    const initialAbono = Number(form.valorAbonado || 0);
    let remaining = initialAbono;
    const payloadLineas = allLineas.map((l) => {
      const applied = editingId ? l.prevAbonado : Math.min(l.total, remaining);
      if (!editingId) remaining -= applied;
      const { total: _t, prevAbonado: _p, ...rest } = l;
      return { ...rest, valorAbonado: applied };
    });
    if (!editingId && initialAbono > 0) {
      const detalle = payloadLineas
        .filter((l: any) => l.valorAbonado > 0)
        .map((l: any) => `${l.valorAbonado >= l.cantidad * l.precioVenta ? "PAGO COMPLETO" : "ABONO PARCIAL"}: ${l.productoNombre} - ${formatCurrency(l.valorAbonado)}`)
        .join("\n");
      const confirmado = window.confirm(
        `Ventas Diarias para el abono inicial (${formatCurrency(initialAbono)}):\n\n${detalle}\n\n¿Confirmas registrar estos productos en Ventas Diarias?`,
      );
      if (!confirmado) return;
    }

    const data = {
      tipo: TIPO,
      concepto: form.concepto.trim(),
      fechaFactura: form.fechaFactura,
      placaVehiculo: form.placaVehiculo || undefined,
      nombreCliente: form.nombreCliente,
      telefonoCliente: form.telefonoCliente || undefined,
      descripcion: form.descripcion?.trim() || undefined,
      valorCredito: totalFinal,
      valorAbonado: initialAbono,
      ...( !editingId && initialAbono > 0
        ? {
            abonoInicialFecha: form.fechaFactura,
            abonoInicialVentaFecha: form.fechaFactura,
            abonoInicialRef: form.abonoInicialRef.trim() || undefined,
            abonoInicialFormaPago: form.abonoInicialFormaPago,
          }
        : {}),
      lineas: payloadLineas,
      servicios: servicios
        .filter((servicio) => (parseFloat(servicio.valor) || 0) > 0)
        .map((servicio) => ({
          ...(servicio.id ? { id: servicio.id } : {}),
          tipo: servicio.tipo,
          valor: parseFloat(servicio.valor) || 0,
          trabajadores: calcularDistribucion(
            parseFloat(servicio.valor) || 0,
            servicio.trabajadores,
            servicio.fijados,
          ).map((distribucion) => ({
            id: distribucion.trabajadorId,
            nombre: trabajadores?.find((trabajador) => trabajador.id === distribucion.trabajadorId)?.nombre
              || `Trabajador ${distribucion.trabajadorId}`,
            valor: distribucion.valor,
          })),
        })),
    };
    const { valorAbonado: _valorAbonado, ...dataEdicion } = data;

    const options = {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ["/api/creditos"] });
        queryClient.invalidateQueries({ queryKey: ["/api/manoobra"] });
        queryClient.invalidateQueries({ queryKey: ["/api/trabajadores"] });
        setShowForm(false);
        setEditingId(null);
        setForm({ ...emptyForm });
        setLineas([
          {
            id: -Date.now(),
            cantidad: "1",
            productoNombre: "",
            marca: "",
            precioVenta: "",
            precioCompra: "0",
          },
        ]);
        setServicios([]);
        setAplicaIva(false);
        setIvaLinea({});
        setEditingHasAbonos(false);
      },
    };
    if (editingId) {
      actualizarMutation.mutate(
        { id: editingId, data: dataEdicion },
        {
          ...options,
          onError: async (error) => {
            if (!esFalloDeRed(error)) {
              toast({
                title: "No se pudo guardar",
                description:
                  error instanceof Error ? error.message : String(error),
                variant: "destructive",
              });
              return;
            }
            await encolarOperacion({
              operationId: obtenerIdOperacionOffline(error),
              tipo: "credito",
              metodo: "PUT",
              endpoint: `/creditos/${editingId}`,
              payload: dataEdicion,
            });
            toast({
              title: "Guardado sin conexión",
              description:
                "Este cambio se sincronizará automáticamente cuando vuelva internet.",
            });
            options.onSuccess?.();
          },
        },
      );
    } else {
      const lineasOptimistas = payloadLineas.map((l: any, i: number) => {
        const total =
          (parseFloat(l.cantidad) || 0) * parseNumberCO(l.precioVenta);
        return {
          ...l,
          id: -Date.now() - i,
          total,
          valorRestante: total - (l.valorAbonado || 0),
        };
      });
      agregarFilaOptimista(queryClient, ["/api/creditos", { tipo: TIPO }], {
        ...data,
        lineas: lineasOptimistas,
        valorRestante: data.valorCredito - data.valorAbonado,
      });

      crearMutation.mutate(
        { data },
        {
          ...options,
          onError: async (error) => {
            if (!esFalloDeRed(error)) {
              toast({
                title: "No se pudo guardar",
                description:
                  error instanceof Error ? error.message : String(error),
                variant: "destructive",
              });
              return;
            }
            await encolarOperacion({
              operationId: obtenerIdOperacionOffline(error),
              tipo: "credito",
              metodo: "POST",
              endpoint: "/creditos",
              payload: data,
            });
            toast({
              title: "Guardado sin conexión",
              description:
                "Este crédito se sincronizará automáticamente cuando vuelva internet.",
            });
            options.onSuccess?.();
          },
        },
      );
    }
  };

  const resetPay = () => {
    setShowPay(null);
    setAbono("");
    setAbonoFecha(fechaHoyColombia());
    setAbonoRef("");
    setLineasSeleccionadas([]);
    setEditingAbonoId(null);
    setAbonoFormaPago("efectivo");
  };

  const balancesPago = (credito: any) => {
    const pagoEditado = credito.abonos?.find((pago: any) => pago.id === editingAbonoId);
    return credito.lineas.map((linea: any) => ({
      lineId: linea.id,
      remaining: linea.valorRestante + Number(pagoEditado?.lineas?.find((detalle: any) => detalle.lineaId === linea.id)?.valor || 0),
    }));
  };

  const obtenerAsignacionesAbono = (credito: any, monto = Number(abono)) => {
    const balances = balancesPago(credito);
    const balancesSeleccionados = balances.filter((linea: any) =>
      lineasSeleccionadas.includes(linea.lineId),
    );
    const idsEnOrden = selectPaymentLinesForAmount(monto, balancesSeleccionados);
    return calculatePaymentAllocations(monto, idsEnOrden, balances);
  };

  const totalSeleccionadoAbono = (credito: any) => {
    const balances = balancesPago(credito);
    return balances
      .filter((linea: any) => lineasSeleccionadas.includes(linea.lineId))
      .reduce((total: number, linea: any) => total + linea.remaining, 0);
  };

  const descripcionCoberturaLinea = (credito: any, linea: any, valorAplicado: number) => {
    const cantidad = Number(linea.cantidad) || 0;
    const precioUnidad = parseNumberCO(linea.precioVenta);
    if (cantidad <= 0 || precioUnidad <= 0) return "";

    const pagoEditado = credito.abonos?.find((pago: any) => pago.id === editingAbonoId);
    const valorPagoEditado = Number(
      pagoEditado?.lineas?.find((detalle: any) => detalle.lineaId === linea.id)?.valor || 0,
    );
    const pagadoAntes = Math.max(0, Number(linea.valorAbonado || 0) - valorPagoEditado);
    const cobertura = getPaymentLineCoverage(cantidad, precioUnidad, pagadoAntes, valorAplicado);
    const detalleUnidades = `Unidades completas cubiertas: ${cobertura.completeUnits}/${cantidad}`;

    return cobertura.partialUnitValue > 0 && cobertura.completeUnits < cantidad
      ? `${detalleUnidades} + ${formatCurrency(cobertura.partialUnitValue)} abonados a la unidad ${cobertura.completeUnits + 1}`
      : detalleUnidades;
  };

  const renderDetalleAsignacion = (credito: any, linea: any, valorAplicado: number) => {
    const restante = balancesPago(credito).find((balance: any) => balance.lineId === linea.id)?.remaining || 0;
    const pagoCompleto = valorAplicado >= restante - 0.01;
    return (
      <span className="block break-words text-[10px] leading-tight text-primary">
        {pagoCompleto ? "Pago completo" : "Abono parcial"}: {formatCurrency(valorAplicado)}
        {" · "}{descripcionCoberturaLinea(credito, linea, valorAplicado)}
      </span>
    );
  };

  const cambiarMontoAbono = (credito: any, value: string) => {
    setAbono(value);
    setLineasSeleccionadas(selectPaymentLinesForAmount(Number(value), balancesPago(credito)));
  };

  const alternarLineaSeleccionada = (credito: any, lineId: number) => {
    setLineasSeleccionadas((prev) => {
      const next = new Set(prev);
      if (next.has(lineId)) next.delete(lineId);
      else next.add(lineId);
      return credito.lineas
        .map((linea: any) => linea.id)
        .filter((id: number) => next.has(id));
    });
  };

  const renderResumenAbono = (credito: any) => {
    const monto = Number(abono);
    const asignaciones = obtenerAsignacionesAbono(credito, monto);
    const totalAplicado = asignaciones.reduce((total, linea) => total + linea.value, 0);
    const faltante = Math.max(0, monto - totalAplicado);
    const disponibleSeleccionado = totalSeleccionadoAbono(credito);

    return (
      <div className="rounded-lg bg-muted/50 px-2.5 py-2 text-[11px] space-y-1" aria-live="polite">
        <div className="flex justify-between gap-2">
          <span>Valor del abono</span>
          <span className="font-medium">{formatCurrency(Number.isFinite(monto) ? monto : 0)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Disponible en productos seleccionados</span>
          <span>{formatCurrency(disponibleSeleccionado)}</span>
        </div>
        <div className="flex justify-between gap-2 font-semibold">
          <span>Total que se aplicará</span>
          <span>{formatCurrency(totalAplicado)}</span>
        </div>
        {monto > 0 && faltante > 0.01 ? (
          <p className="text-destructive">
            Faltan {formatCurrency(faltante)} por asignar. Selecciona más productos o reduce el abono.
          </p>
        ) : monto > 0 ? (
          <p className="text-green-600">El valor del abono está cubierto por la selección.</p>
        ) : (
          <p className="text-muted-foreground">Ingresa el valor para calcular qué productos se pueden pagar.</p>
        )}
      </div>
    );
  };

  const puedeConfirmarAbono = (credito: any) => {
    const monto = Number(abono);
    if (!Number.isFinite(monto) || monto <= 0) return false;
    const totalAplicado = obtenerAsignacionesAbono(credito, monto)
      .reduce((total, linea) => total + linea.value, 0);
    return Math.abs(totalAplicado - monto) <= 0.01;
  };

  const handleAbono = (c: any) => {
    const abonoNum = parseFloat(abono);
    if (!abonoNum || abonoNum <= 0) {
      alert("Valor inválido");
      return;
    }
    if (!lineasSeleccionadas.length) {
      alert("Selecciona al menos un producto");
      return;
    }
    const pagoEditado = c.abonos?.find((pago: any) => pago.id === editingAbonoId);
    const maxDisponible = getMaximumPayment(c.valorCredito, c.valorAbonado, pagoEditado?.valorTotal || 0);
    if (Math.round(abonoNum * 100) > Math.round(maxDisponible * 100)) {
      alert(`El abono no puede superar ${formatCurrency(maxDisponible)}`);
      return;
    }
    const allocations = obtenerAsignacionesAbono(c, abonoNum);
    const selected = allocations
      .map((allocation) => c.lineas.find((linea: any) => linea.id === allocation.lineId))
      .filter(Boolean);
    const lineasAbono = orderAllocationsByCreditLines(allocations.map((allocation) => ({ lineaId: allocation.lineId, valor: allocation.value })), c.lineas.map((linea: any) => linea.id));
    const sumaLineas = lineasAbono.reduce((suma: number, linea: any) => suma + linea.valor, 0);
    if (Math.abs(sumaLineas - abonoNum) > 0.01) {
      alert("La suma de los productos seleccionados no coincide con el valor del abono");
      return;
    }
    const balances = balancesPago(c);
    const detalle = lineasAbono
      .map((linea: any) => {
        const producto = selected.find((item: any) => item.id === linea.lineaId);
        const restante = balances.find((balance: any) => balance.lineId === linea.lineaId)?.remaining || 0;
        return `${linea.valor >= restante - 0.01 ? "PAGO COMPLETO" : "ABONO PARCIAL"}: ${producto?.productoNombre || "Producto"} - ${formatCurrency(linea.valor)}`;
      })
      .join("\n");
    const parcial = lineasAbono.find((linea: any) => linea.valor < (balances.find((balance: any) => balance.lineId === linea.lineaId)?.remaining || 0) - 0.01);
    const productoParcial = parcial && selected.find((producto: any) => producto.id === parcial.lineaId);
    const avisoParcial = productoParcial ? `\n\n⚠️ ABONO PARCIAL: ${productoParcial.productoNombre}. Será el único producto que quede parcialmente pagado.` : "";
    const tieneIva = selected.some((producto: any) => producto.productoNombre === "IVA (19%)");
    const incluirIvaVentasDiarias = tieneIva && readDailyIvaPreference(localStorage)
      ? window.confirm("Este crédito tiene una línea de IVA. ¿Deseas incluirla también en Ventas Diarias?")
      : false;
    if (!window.confirm(`Ventas Diarias para el abono (${formatCurrency(abonoNum)}):\n\n${detalle}${avisoParcial}\n\n¿Confirmas registrar estos productos?`)) return;

    const onSuccess = () => {
      queryClient.invalidateQueries({ queryKey: ["/api/creditos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ventas"] });
      resetPay();
    };

    const payload: any = {
      valor: abonoNum,
      lineas: lineasAbono,
      fechaAbono: abonoFecha,
      fechaVentaDiaria: abonoFecha,
      registrarIvaVentasDiarias: incluirIvaVentasDiarias,
      customRef: abonoRef.trim() || undefined,
      formaPago: abonoFormaPago,
    };

    if (editingAbonoId !== null) {
      editarAbonoMutation.mutate(
        { id: c.id, abonoId: editingAbonoId, data: payload as any },
        { onSuccess },
      );
    } else {
      abonarMutation.mutate(
        { id: c.id, data: payload },
        {
          onSuccess,
          onError: async (error) => {
            if (!esFalloDeRed(error)) {
              toast({
                title: "No se pudo guardar",
                description:
                  error instanceof Error ? error.message : String(error),
                variant: "destructive",
              });
              return;
            }
            await encolarOperacion({
              operationId: obtenerIdOperacionOffline(error),
              tipo: "credito",
              metodo: "POST",
              endpoint: `/creditos/${c.id}/abono`,
              payload: {
                valor: abonoNum,
                lineas: lineasAbono,
                formaPago: abonoFormaPago,
              },
            });
            toast({
              title: "Guardado sin conexión",
              description:
                "Este abono se sincronizará automáticamente cuando vuelva internet.",
            });
            onSuccess();
          },
        },
      );
    }
  };

  const confirmarYEliminarAbono = () => {
    if (!confirmarCancelarPago) return;
    const { creditoId, abonoId } = confirmarCancelarPago;
    setConfirmarCancelarPago(null);
    eliminarAbonoMutation.mutate(
      { id: creditoId, abonoId },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/creditos"] });
          queryClient.invalidateQueries({ queryKey: ["/api/ventas"] });
        },
      },
    );
  };

  const [deleteCreditoId, setDeleteCreditoId] = useState<number | null>(null);
  const handleEliminar = (id: number) => setDeleteCreditoId(id);

  const toggleExpandAbonos = (id: number) => {
    setExpandedAbonos((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const q = busqueda.trim();
  const hayFiltros = !!(
    busqueda ||
    filtroDesde ||
    filtroHasta ||
    filtroPlaca ||
    filtroFechaExacta ||
    filtroMes ||
    filtroMora ||
    filtroValor
  );
  const allCreditos = useMemo(() => {
    if (!creditos) return [];
    return creditos.filter((c) => {
      if (q && !coincideBusquedaCredito(c, q)) return false;
      if (filtroDesde && c.fechaFactura < filtroDesde) return false;
      if (filtroHasta && c.fechaFactura > filtroHasta) return false;
      if (filtroFechaExacta && c.fechaFactura !== filtroFechaExacta)
        return false;
      if (filtroMes && !c.fechaFactura.startsWith(filtroMes)) return false;
      if (
        filtroPlaca &&
        !(c.placaVehiculo || "")
          .toLowerCase()
          .includes(filtroPlaca.toLowerCase())
      )
        return false;
      const mora = diasVencidos(c.fechaFactura);
      if (filtroMora && c.valorRestante <= 0) return false;
      if (filtroMora === "1-15" && (mora < 1 || mora > 15)) return false;
      if (filtroMora === "16-30" && (mora < 16 || mora > 30)) return false;
      if (filtroMora === "31-45" && (mora < 31 || mora > 45)) return false;
      if (filtroMora === "46-60" && (mora < 46 || mora > 60)) return false;
      if (filtroMora === "61-90" && (mora < 61 || mora > 90)) return false;
      if (filtroMora === "91-180" && (mora < 91 || mora > 180)) return false;
      if (filtroMora === "181+" && mora < 181) return false;
      if (filtroValor) {
        const valor = Number(filtroValor);
        const total = Number(c.valorCredito) || 0;
        if (filtroValorModo === "menorIgual" && total > valor) return false;
        if (filtroValorModo === "igual" && total !== valor) return false;
        if (
          filtroValorModo === "hasta20" &&
          (total < valor || total > valor * 1.2)
        )
          return false;
      }
      return true;
    });
  }, [
    creditos,
    q,
    filtroDesde,
    filtroHasta,
    filtroPlaca,
    filtroFechaExacta,
    filtroMes,
    filtroMora,
    filtroValor,
    filtroValorModo,
  ]);

  const pendientes = allCreditos.filter((c) => c.valorRestante > 0);
  const pagados = allCreditos.filter((c) => c.valorRestante <= 0);
  const totalDeben = pendientes.reduce((s, c) => s + c.valorRestante, 0);

  const creditosDelDia = useMemo(() => {
    return [...(creditos ?? [])]
      .filter(
        (credito) =>
          credito.valorRestante > 0 && credito.fechaFactura === fechaTabla,
      )
      .sort((a, b) => {
        const orden =
          (a.ordenImpresion ?? Number.MAX_SAFE_INTEGER) -
          (b.ordenImpresion ?? Number.MAX_SAFE_INTEGER);
        const fechaA = Date.parse(String(a.creadoEn ?? ""));
        const fechaB = Date.parse(String(b.creadoEn ?? ""));
        const creacion =
          Number.isNaN(fechaA) || Number.isNaN(fechaB) ? 0 : fechaA - fechaB;
        return orden || creacion || a.id - b.id;
      });
  }, [creditos, fechaTabla]);

  const creditosParaTabla = useMemo(() => {
    if (!ordenLocal) return creditosDelDia;
    const idsActuales = new Set(creditosDelDia.map((credito) => credito.id));
    const idsLocales = new Set(ordenLocal.map((credito) => credito.id));
    return [
      ...ordenLocal.filter((credito) => idsActuales.has(credito.id)),
      ...creditosDelDia.filter((credito) => !idsLocales.has(credito.id)),
    ];
  }, [creditosDelDia, ordenLocal]);

  const creditosParaImprimir = creditosParaTabla;
  const fechaSeleccionadaLabel = new Date(`${fechaTabla}T12:00:00`).toLocaleDateString(
    "es-CO",
    { year: "numeric", month: "long", day: "numeric" },
  );

  // Group pendientes by month
  const porMes = useMemo(() => {
    const map = new Map<string, typeof pendientes>();
    pendientes.forEach((c) => {
      const mes = c.fechaFactura.slice(0, 7);
      if (!map.has(mes)) map.set(mes, []);
      map.get(mes)!.push(c);
    });
    return Array.from(map.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([mes, items]) => ({
        mes,
        label: new Date(mes + "-15").toLocaleDateString("es-CO", {
          year: "numeric",
          month: "long",
        }),
        items: items.sort((a, b) =>
          b.fechaFactura.localeCompare(a.fechaFactura),
        ),
      }));
  }, [pendientes]);

  const handleReordenarCreditos = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = creditosParaTabla.findIndex((credito) => credito.id === active.id);
    const newIndex = creditosParaTabla.findIndex((credito) => credito.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;

    const nuevoOrden = arrayMove(creditosParaTabla, oldIndex, newIndex);
    setOrdenLocal(nuevoOrden);
    const ids = nuevoOrden
      .map((credito) => credito.id)
      .filter((id) => Number.isInteger(id) && id > 0);

    try {
      const response = await fetch(`${API}/creditos/reordenar`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, fecha: fechaTabla }),
      });
      if (!response.ok) {
        throw new Error(
          (await response.json().catch(() => null))?.error || `Error ${response.status}`,
        );
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/creditos"] });
    } catch (error) {
      setOrdenLocal(null);
      toast({
        title: "No se pudo guardar el orden",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
  };

  return (
    <Layout>
      {/* ===== PRINT ZONE — only visible when printing ===== */}
      {createPortal(<div className="print-zone print-only">
        {/* Date header */}
        <div className="print-date-header">
          Créditos Pendientes del {fechaSeleccionadaLabel}
        </div>
        <table className="creditos-print-table">
          <thead>
            <tr>
              <th style={{ width: "12%" }}>Fecha</th>
              <th style={{ width: "9%" }}>Vehículo</th>
              <th style={{ width: "18%" }}>Cliente</th>
              <th style={{ width: "13%" }}>Teléfono</th>
              <th style={{ width: "9%" }}>Factura</th>
              <th style={{ width: "10%", textAlign: "right" }}>Total Deuda</th>
              <th style={{ width: "10%", textAlign: "right" }}>Abono</th>
              <th style={{ width: "9%" }}>Fecha Abono</th>
              <th style={{ width: "10%", textAlign: "right" }}>Restante</th>
            </tr>
          </thead>
          <tbody>
            {creditosParaImprimir.map((c) => {
              const ultimoAbono =
                c.abonos && c.abonos.length > 0 ? c.abonos[0] : null;
              const fechaAbonoStr = ultimoAbono
                ? new Date(ultimoAbono.fecha + "T12:00:00").toLocaleDateString(
                    "es-CO",
                  )
                : "—";
              const espacioParaNotas = <span className="credit-note-space" aria-hidden="true" />;
              return (
                <Fragment key={c.id}>
                  <tr key={`data-${c.id}`} className="print-credito-data">
                    <td>
                      {new Date(
                        c.fechaFactura + "T12:00:00",
                      ).toLocaleDateString("es-CO")}
                      {espacioParaNotas}
                    </td>
                    <td>{c.placaVehiculo || "—"}{espacioParaNotas}</td>
                    <td>{c.nombreCliente}{espacioParaNotas}</td>
                    <td>{formatTelefono(c.telefonoCliente) || "—"}{espacioParaNotas}</td>
                    <td>{c.concepto || "—"}{espacioParaNotas}</td>
                    <td style={{ textAlign: "right" }}>
                      $ {c.valorCredito.toLocaleString("es-CO")}
                      {espacioParaNotas}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {c.valorAbonado > 0
                        ? `$ ${c.valorAbonado.toLocaleString("es-CO")}`
                        : "—"}
                      {espacioParaNotas}
                    </td>
                    <td>{fechaAbonoStr}{espacioParaNotas}</td>
                    <td style={{ textAlign: "right" }}>
                      $ {c.valorRestante.toLocaleString("es-CO")}
                      {espacioParaNotas}
                    </td>
                  </tr>
                </Fragment>
              );
            })}
            {creditosParaImprimir.length === 0 && (
              <tr>
                <td
                  colSpan={9}
                  style={{
                    textAlign: "center",
                    padding: "12px",
                    fontStyle: "italic",
                  }}
                >
                  No hay créditos pendientes
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>, document.body)}
      {/* ===== END PRINT ZONE ===== */}

      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h1 className="text-2xl lg:text-3xl font-display font-bold text-foreground">
              Créditos
            </h1>
            <p className="text-muted-foreground mt-1 text-sm">
              Gestión de créditos y cobros pendientes de clientes.
            </p>
          </div>
          <div className="flex gap-2 flex-wrap">
            <div ref={printMenuRef} className="relative no-print">
              <button
                onClick={() => setPrintMenu((p) => !p)}
                className="flex items-center gap-2 px-4 py-2.5 bg-secondary text-secondary-foreground rounded-xl font-medium hover:bg-secondary/80 transition-all border border-border text-sm"
              >
                <Printer className="w-4 h-4" />
                Imprimir
              </button>
              {printMenu && (
                <div className="absolute left-0 top-full mt-1 z-50 w-[min(13rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border bg-card shadow-2xl sm:left-auto sm:right-0">
                  <button
                    onClick={() => handlePrintWithOrientation("portrait")}
                    className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted text-sm text-left transition-colors"
                  >
                    <span className="text-base">📄</span> Vertical (retrato)
                  </button>
                  <button
                    onClick={() => handlePrintWithOrientation("landscape")}
                    className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted text-sm text-left transition-colors"
                  >
                    <span className="text-base">📃</span> Horizontal (paisaje)
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={openNew}
              className="no-print flex items-center gap-2 px-4 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-all shadow-lg text-sm"
            >
              <Plus className="w-4 h-4" /> Nuevo Crédito
            </button>
          </div>
        </div>

        <section className="no-print overflow-hidden rounded-2xl border border-border bg-card">
          <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                Créditos pendientes para organizar
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {creditosParaTabla.length} crédito{creditosParaTabla.length === 1 ? "" : "s"}
              </p>
            </div>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              Fecha de registro
              <input
                type="date"
                value={fechaTabla}
                onChange={(event) => {
                  if (!event.target.value) return;
                  setFechaTabla(event.target.value);
                  setOrdenLocal(null);
                }}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
              />
            </label>
          </div>
          <DndContext
            sensors={sensores}
            collisionDetection={closestCenter}
            onDragEnd={handleReordenarCreditos}
          >
            <div className="overflow-x-auto">
              <table className="mobile-card-table w-full min-w-[1120px] text-sm">
                <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="p-2">Fecha</th>
                    <th className="p-2">Vehículo</th>
                    <th className="p-2">Cliente</th>
                    <th className="p-2">Teléfono</th>
                    <th className="p-2">Factura</th>
                    <th className="p-2 text-right">Total Deuda</th>
                    <th className="p-2 text-right">Abono</th>
                    <th className="p-2">Fecha Abono</th>
                    <th className="p-2 text-right">Restante</th>
                  </tr>
                </thead>
                <tbody>
                  <SortableContext
                    items={creditosParaTabla.map((credito) => credito.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    {creditosParaTabla.map((credito) => (
                      <FilaCreditoSortable key={credito.id} credito={credito} />
                    ))}
                  </SortableContext>
                  {creditosParaTabla.length === 0 && (
                    <tr>
                      <td colSpan={9} className="p-6 text-center text-sm text-muted-foreground">
                        No hay créditos pendientes en la fecha seleccionada.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </DndContext>
        </section>

        {totalDeben > 0 && (
          <div className="bg-destructive/10 border border-destructive/20 rounded-2xl px-6 py-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
            <p className="text-sm font-medium text-destructive">
              Total que nos deben
            </p>
            <p className="text-2xl font-display font-bold text-destructive">
              {formatCurrency(totalDeben)}
            </p>
          </div>
        )}

        <div className="space-y-3">
          <div className="relative w-full max-w-xl">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Buscar por nombre, teléfono, factura o placa..."
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              className="w-full pl-9 pr-9 py-2.5 bg-card border border-border rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm"
            />
            {busqueda && (
              <button
                onClick={() => setBusqueda("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="rounded-2xl border border-border bg-card/70 p-3 sm:p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Filtros de consulta
              </p>
              {hayFiltros && (
                <button
                  onClick={() => {
                    setBusqueda("");
                    setFiltroDesde("");
                    setFiltroHasta("");
                    setFiltroPlaca("");
                    setFiltroFechaExacta("");
                    setFiltroMes("");
                    setFiltroMora("");
                    setFiltroValor("");
                  }}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  Limpiar filtros
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[1fr_1.25fr_1fr_0.8fr_1.35fr_0.9fr] gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Fecha exacta
                </label>
                <input
                  type="date"
                  value={filtroFechaExacta}
                  onChange={(e) => setFiltroFechaExacta(e.target.value)}
                  className="bg-card border border-border rounded-xl px-3 py-2 text-sm outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Mes y año
                </label>
                <input
                  type="month"
                  value={filtroMes}
                  onChange={(e) => setFiltroMes(e.target.value)}
                  className="bg-card border border-border rounded-xl px-3 py-2 text-sm outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Mora
                </label>
                <select
                  value={filtroMora}
                  onChange={(e) => setFiltroMora(e.target.value)}
                  className="bg-card border border-border rounded-xl px-3 py-2 text-sm outline-none"
                >
                  <option value="">Cualquier mora</option>
                  <option value="1-15">1-15 días</option>
                  <option value="16-30">16-30 días</option>
                  <option value="31-45">31-45 días</option>
                  <option value="46-60">46-60 días</option>
                  <option value="61-90">61-90 días</option>
                  <option value="91-180">91-180 días</option>
                  <option value="181+">Más de 6 meses</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Valor
                </label>
                <input
                  type="number"
                  min="0"
                  placeholder="$"
                  value={filtroValor}
                  onChange={(e) => setFiltroValor(e.target.value)}
                  className="w-28 bg-card border border-border rounded-xl px-3 py-2 text-sm outline-none"
                />
              </div>
              <select
                aria-label="Regla de valor"
                value={filtroValorModo}
                onChange={(e) =>
                  setFiltroValorModo(e.target.value as typeof filtroValorModo)
                }
                className="bg-card border border-border rounded-xl px-3 py-2 text-sm outline-none"
              >
                <option value="menorIgual">Menor o igual</option>
                <option value="igual">Igual</option>
                <option value="hasta20">Hasta 20% mayor</option>
              </select>
              <div className="relative">
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Placa / Vehículo
                </label>
                <input
                  type="text"
                  placeholder="Placa..."
                  value={filtroPlaca}
                  onChange={(e) => setFiltroPlaca(e.target.value)}
                  className="w-32 bg-card border border-border rounded-xl px-3 py-2 text-sm outline-none"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Form */}
        {showForm && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-2 sm:p-5">
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="credito-form-titulo"
              className="max-h-[96vh] w-full max-w-6xl overflow-y-auto rounded-2xl border border-border bg-card shadow-2xl"
            >
            <div className="overflow-hidden rounded-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-muted/95 px-5 py-4 backdrop-blur sm:px-6">
              <h3 className="text-lg font-display font-bold">
                <span id="credito-form-titulo">
                {editingId ? "Editar" : "Nuevo"} Crédito
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                aria-label="Cerrar formulario de crédito"
                className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="w-5 h-5 text-muted-foreground" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              {formErrors.length > 0 && (
                <div className="bg-destructive/10 border border-destructive/20 rounded-xl p-3">
                  {formErrors.map((e, i) => (
                    <p key={i} className="text-destructive text-sm">
                      • {e}
                    </p>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-muted-foreground mb-1">
                    Concepto / No. Remisión{" "}
                    <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: R2568 03-AGOST"
                    list="referencias-creditos-recientes"
                    value={form.concepto}
                    onChange={(e) =>
                      setForm({ ...form, concepto: e.target.value })
                    }
                    className="w-full bg-background border border-primary/30 px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm font-mono"
                  />
                  <datalist id="referencias-creditos-recientes">
                    {referenciasRecientes.map((referencia) => (
                      <option key={referencia} value={referencia} />
                    ))}
                  </datalist>
                  <p className="text-xs text-muted-foreground mt-1">
                    Se usará como referencia en Ventas Diarias al registrar
                    pagos.
                  </p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted-foreground mb-1">
                    Cliente <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="hidden"
                    value={form.nombreCliente}
                    readOnly
                  />
                  <SearchableSelect
                    opciones={(clientes || []).map((c) => ({
                      id: c.nombre,
                      recentId: String(c.id),
                      nombre: c.nombre,
                    }))}
                    value={form.nombreCliente}
                    onChange={handleClienteSelect}
                    placeholder="Nombre del cliente (selecciona o escribe)"
                    allowCustom
                    recentKey="clientes-recientes"
                  />
                  {clientes && clientes.length > 0 && (
                    <p className="text-xs text-muted-foreground mt-1">
                      Escribe para buscar clientes guardados o ingresa uno
                      nuevo.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted-foreground mb-1">
                    Fecha <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="date"
                    value={form.fechaFactura}
                    onChange={(e) =>
                      setForm({ ...form, fechaFactura: e.target.value })
                    }
                    className="w-full bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted-foreground mb-1">
                    Placa / Vehículo
                  </label>
                  {(() => {
                    const clienteActivo = clientes?.find(
                      (c) => c.nombre === form.nombreCliente,
                    );
                    const vehiculosActivo =
                      (clienteActivo as any)?.vehiculos ?? [];
                    return (
                      <>
                        <input
                          type="text"
                          value={form.placaVehiculo}
                          list="vehiculos-cr-list"
                          onChange={(e) =>
                            setForm({ ...form, placaVehiculo: e.target.value })
                          }
                          placeholder={
                            vehiculosActivo.length > 0
                              ? "Selecciona o escribe placa"
                              : "Ej: ABC123 o MICRO 143 VIACOLTUR"
                          }
                          className="w-full bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm"
                        />
                        <datalist id="vehiculos-cr-list">
                          {vehiculosActivo.map((v: any) => (
                            <option key={v.placa} value={v.placa}>
                              {v.placa}
                              {v.marca ? ` — ${v.marca}` : ""}
                              {v.modelo ? ` ${v.modelo}` : ""}
                            </option>
                          ))}
                          {placasRecientes
                            .filter((placa) => !vehiculosActivo.some((vehiculo: any) => vehiculo.placa === placa))
                            .map((placa) => <option key={placa} value={placa} />)}
                        </datalist>
                      </>
                    );
                  })()}
                </div>
                <div>
                  <label className="block text-sm font-medium text-muted-foreground mb-1">
                    Teléfono
                  </label>
                  <input
                    type="text"
                    placeholder="(310) 420 1761"
                    value={form.telefonoCliente}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        telefonoCliente: formatTelefono(e.target.value),
                      })
                    }
                    className="w-full bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm"
                  />
                </div>
              </div>

              {/* Product lines */}
              <div>
                <label className="block text-sm font-medium text-muted-foreground mb-2">
                  Productos
                </label>
                <div className="overflow-x-auto">
                  <table className="mobile-card-table w-full text-sm min-w-[560px]">
                    <thead>
                      <tr className="bg-muted text-muted-foreground border-b border-border text-xs">
                        <th className="px-3 py-2 font-medium">Producto</th>
                        <th className="px-3 py-2 font-medium w-24">Cant</th>
                        <th className="px-3 py-2 font-medium w-28">
                          P. Compra
                        </th>
                        <th className="px-3 py-2 font-medium w-28">P. Venta</th>
                        <th className="px-3 py-2 font-medium w-24">Total</th>
                        {showSaldoPorLinea && (
                          <th className="px-3 py-2 font-medium w-24 text-amber-500">
                            Saldo
                          </th>
                        )}
                        <th className="px-3 py-2 w-6"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {lineas.map((linea) => {
                        const cantidadActual = parseFloat(linea.cantidad) || 0;
                        const precioVentaActual = parseNumberCO(linea.precioVenta);
                        const totalLineaActual = cantidadActual * precioVentaActual;
                        const abonadoLinea = linea.valorAbonado ?? 0;
                        const tieneAbonosLinea = abonadoLinea > 0;
                        const lineaPagada = tieneAbonosLinea && abonadoLinea >= totalLineaActual - 0.01;
                        const totalMenorAlAbono = tieneAbonosLinea && totalLineaActual + 0.01 < abonadoLinea;
                        const etiquetaPago = lineaPagada
                          ? "Pagado"
                          : tieneAbonosLinea
                            ? "Abono parcial"
                            : "Pendiente";
                        return (
                        <tr key={linea.id}>
                          <td data-label="Producto" className="px-3 py-2">
                            {tieneAbonosLinea ? (
                              <div className="font-medium text-foreground">{linea.productoNombre}</div>
                            ) : (
                              <SearchableSelect
                                opciones={(productos || []).map(
                                  (p): ProductoOpcion => ({
                                    id: String(p.id),
                                    nombre: p.nombre,
                                    codigo: p.codigo,
                                    marca: p.marca || undefined,
                                    tipo: p.tipo || undefined,
                                    referencia: p.referencia || undefined,
                                    adicional: p.adicional || undefined,
                                    precioVenta: p.tieneIva ? p.precioVentaConIva : p.precioVentaSinIva,
                                    stockActual: p.stockActual,
                                    stockMinimo: p.stockMinimo,
                                  }),
                                )}
                                value={
                                  linea.productoId ? String(linea.productoId) : linea.productoCodigo === SPECIAL_EXTERNO ? SPECIAL_EXTERNO : ""
                                }
                                onChange={(id) =>
                                  handleProductoSelect(linea.id, id)
                                }
                                placeholder="Buscar producto..."
                                recentKey="creditos-productos-recientes"
                                compact
                              />
                            )}
                            {linea.productoId && (
                              <p className="mt-1 break-words text-xs font-medium text-foreground sm:hidden">
                                {linea.productoNombre}
                              </p>
                            )}
                            {linea.valorAbonado !== undefined && (
                              <span className={`mt-1 inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-medium ${lineaPagada ? "bg-emerald-500/10 text-emerald-500" : tieneAbonosLinea ? "bg-amber-500/10 text-amber-500" : "bg-muted text-muted-foreground"}`}>
                                {etiquetaPago}
                              </span>
                            )}
                            {linea.productoCodigo === SPECIAL_EXTERNO && !tieneAbonosLinea && <input type="text" value={linea.productoNombre} onChange={(e) => updateLinea(linea.id, "productoNombre", e.target.value)} placeholder="Nombre del producto externo" className="w-full mt-1 bg-background border border-amber-500/50 px-3 py-1.5 rounded-lg text-xs focus:ring-1 focus:ring-amber-500 outline-none" />}
                            {linea.stockActual !== null &&
                              linea.stockActual !== undefined &&
                              (linea.stockActual === 0 ? (
                                <p className="text-red-500 dark:text-red-400 text-[10px] mt-0.5 leading-tight font-medium">
                                  ⚠ Sin existencias — stock en 0
                                </p>
                              ) : linea.stockActual <=
                                (linea.stockMinimo ?? 0) ? (
                                <p className="text-yellow-500 dark:text-yellow-400 text-[10px] mt-0.5 leading-tight font-medium">
                                  ⚠ Pocas existencias ({linea.stockActual} en
                                  stock)
                                </p>
                              ) : null)}
                          </td>
                          <td data-label="Cantidad" className="px-3 py-2">
                            <input
                              type="number"
                              min="0"
                              step="0.25"
                              value={linea.cantidad}
                              disabled={linea.pagoCompletoAlEditar}
                              onChange={(e) => updateLinea(linea.id, "cantidad", e.target.value)}
                              className="w-full bg-background border border-border px-2 py-1.5 rounded-lg text-xs focus:ring-1 focus:ring-primary outline-none text-center disabled:opacity-60"
                            />
                          </td>
                          <td data-label="P. Compra" className="px-3 py-2">
                            <input
                              type="text"
                              inputMode="decimal"
                              min="0"
                              value={linea.precioCompra}
                              disabled={tieneAbonosLinea}
                              onChange={(e) =>
                                updateLinea(
                                  linea.id,
                                  "precioCompra",
                                  e.target.value,
                                )
                              }
                              className="w-full bg-background border border-border px-2 py-1.5 rounded-lg text-xs focus:ring-1 focus:ring-primary outline-none disabled:opacity-60"
                              placeholder="P.Compra"
                            />
                          </td>
                          <td data-label="P. Venta" className="px-3 py-2">
                            {(() => {
                              const pv = precioVentaActual;
                              const pc = parseNumberCO(linea.precioCompra);
                              const isBelow =
                                linea.precioVenta !== "" &&
                                linea.precioCompra !== "" &&
                                pc > 0 &&
                                pv < pc;
                              return (
                                <div>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    min="0"
                                    value={linea.precioVenta}
                                    disabled={linea.pagoCompletoAlEditar}
                                    onChange={(e) => updateLinea(linea.id, "precioVenta", e.target.value)}
                                    className={`w-full px-2 py-1.5 rounded-lg text-xs focus:ring-1 outline-none border disabled:opacity-60 ${isBelow || totalMenorAlAbono ? "border-red-500 focus:ring-red-500 bg-red-50 dark:bg-red-950/20 text-red-700 dark:text-red-400" : "bg-background border-border focus:ring-primary"}`}
                                  />
                                  {isBelow && (
                                    <p className="text-red-500 dark:text-red-400 text-[10px] mt-0.5 leading-tight">
                                      ⚠ Menor al costo
                                    </p>
                                  )}
                                  {totalMenorAlAbono && (
                                    <p className="text-red-500 text-[10px] mt-0.5 leading-tight">
                                      ⚠ El total no puede ser menor a {formatCurrency(abonadoLinea)} abonados
                                    </p>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                          <td data-label="Total" className="px-3 py-2 text-xs font-bold text-primary">
                            {formatCurrency(
                              totalLineaActual,
                            )}
                          </td>
                          {showSaldoPorLinea && (
                            <td data-label="Saldo" className="px-3 py-2 text-xs font-semibold text-amber-500">
                              {(() => {
                                return formatCurrency(Math.max(0, totalLineaActual - abonadoLinea));
                              })()}
                            </td>
                          )}
                          <td data-label="Acciones" className="px-3 py-2">
                            <button
                              type="button"
                              onClick={() => removeLinea(linea.id)}
                              disabled={lineas.length === 1 || tieneAbonosLinea}
                              aria-label={tieneAbonosLinea ? "No se puede quitar una línea con pagos" : "Quitar producto"}
                              className="p-1 text-muted-foreground hover:text-destructive disabled:opacity-30"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="border-t border-border bg-muted/30">
                      <tr>
                        <td
                          colSpan={4}
                          className="px-3 py-2 text-right text-xs font-medium text-muted-foreground uppercase"
                        >
                          Total crédito
                        </td>
                        <td className="px-3 py-2 font-bold text-primary text-xs">
                          {formatCurrency(totalFinal)}
                        </td>
                        {showSaldoPorLinea && <td></td>}
                        <td></td>
                      </tr>
                      {showSaldoPorLinea && (
                        <>
                          <tr>
                            <td
                              colSpan={4}
                              className="px-3 py-2 text-right text-xs font-medium text-green-500 uppercase"
                            >
                              Abonado
                            </td>
                            <td className="px-3 py-2 font-semibold text-green-500 text-xs">
                              {formatCurrency(totalAbonados)}
                            </td>
                            <td></td>
                            <td></td>
                          </tr>
                          <tr>
                            <td
                              colSpan={4}
                              className="px-3 py-2 text-right text-xs font-medium text-amber-500 uppercase"
                            >
                              Pendiente
                            </td>
                            <td className="px-3 py-2 font-bold text-amber-500 text-xs">
                              {formatCurrency(
                                Math.max(0, totalFinal - totalAbonados),
                              )}
                            </td>
                            <td></td>
                            <td></td>
                          </tr>
                        </>
                      )}
                    </tfoot>
                  </table>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={addLinea}
                    className="flex items-center gap-2 rounded-lg border border-primary/40 px-3 py-2 text-sm font-medium text-primary transition-colors hover:border-primary hover:bg-primary/10"
                  >
                    <Plus className="w-4 h-4" />
                    Agregar producto
                  </button>
                  <button
                    type="button"
                    onClick={addProductoExterno}
                    className="flex items-center gap-2 rounded-lg border border-amber-500/40 px-3 py-2 text-sm font-medium text-amber-500 transition-colors hover:border-amber-400 hover:bg-amber-500/10"
                  >
                    <Plus className="w-4 h-4" />
                    Producto externo
                  </button>
                  <button
                    type="button"
                    onClick={agregarServicio}
                    disabled={servicios.length >= TIPOS_SERVICIO.length}
                    className="flex items-center gap-2 rounded-lg border border-yellow-500/40 px-3 py-2 text-sm font-medium text-yellow-500 transition-colors hover:border-yellow-400 hover:bg-yellow-500/10 disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" />
                    Servicios
                  </button>
                </div>
              </div>

              {servicios.map((servicio, indice) => (
                <div key={servicio.id ?? `servicio-${indice}`} className="bg-yellow-500/5 border border-yellow-500/20 rounded-xl p-4 space-y-3 animate-in fade-in">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-sm font-medium text-yellow-500">
                      Tipo de servicio
                      <select
                        value={servicio.tipo}
                        onChange={(e) => setServicios((actuales) => actuales.map((item, i) => i === indice ? { ...item, tipo: e.target.value } : item))}
                        disabled={(servicio.valorAbonado ?? 0) > 0}
                        className="ml-2 bg-background border border-border px-2 py-1 rounded-lg text-sm text-foreground"
                      >
                        {TIPOS_SERVICIO
                          .filter((tipo) => tipo === servicio.tipo || !servicios.some((otro, i) => i !== indice && otro.tipo === tipo))
                          .map((tipo) => <option key={tipo} value={tipo}>{tipo}</option>)}
                      </select>
                    </label>
                    {(servicio.valorAbonado ?? 0) > 0 && (
                      <span className={`rounded-md px-2 py-1 text-[10px] font-medium ${servicio.pagoCompletoAlEditar ? "bg-emerald-500/10 text-emerald-500" : "bg-amber-500/10 text-amber-500"}`}>
                        {servicio.pagoCompletoAlEditar ? "Pagado" : "Abono parcial"} · {formatCurrency(servicio.valorAbonado ?? 0)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setServicios((actuales) => actuales.filter((_, i) => i !== indice))}
                      aria-label={`Quitar ${servicio.tipo}`}
                      disabled={(servicio.valorAbonado ?? 0) > 0}
                      className="p-1 text-muted-foreground hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-4 items-start">
                    <div>
                      <label className="block text-xs font-medium text-muted-foreground mb-1">
                        Valor ($)
                      </label>
                      <input
                        type="number"
                        placeholder="0"
                        value={servicio.valor}
                        min={servicio.valorAbonado ?? 0}
                        disabled={servicio.pagoCompletoAlEditar}
                        onChange={(e) => setServicios((actuales) => actuales.map((item, i) => i === indice ? { ...item, valor: e.target.value } : item))}
                        className="w-36 bg-background border border-border px-3 py-2 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm disabled:opacity-60"
                      />
                    </div>
                    <div className="flex-1 min-w-[200px]">
                      <label className="block text-xs font-medium text-muted-foreground mb-1">
                        Trabajadores
                      </label>
                      {editingId && servicio.marca && servicio.trabajadores.length === 0 && (
                        <p className="text-xs text-muted-foreground mb-1">
                          Asignada a: {servicio.marca}
                        </p>
                      )}
                      <ManoObraSelector
                        trabajadores={trabajadores || []}
                        disabled={(servicio.valorAbonado ?? 0) > 0}
                        total={parseFloat(servicio.valor) || 0}
                        seleccionados={servicio.trabajadores}
                        fijados={servicio.fijados}
                        onChangeSeleccionados={(ids) => setServicios((actuales) => actuales.map((item, i) => i === indice ? { ...item, trabajadores: ids } : item))}
                        onChangeFijados={(fijados) => setServicios((actuales) => actuales.map((item, i) => i === indice ? { ...item, fijados } : item))}
                        recentKey="trabajadores-recientes"
                      />
                    </div>
                  </div>
                </div>
              ))}

              <div>
                <label className="block text-sm font-medium text-muted-foreground mb-1">
                  Abono Inicial ($)
                </label>
                <input
                  type="number"
                  placeholder="0"
                  min="0"
                  max={totalFinal}
                  step="0.01"
                  disabled={!!editingId}
                  value={form.valorAbonado}
                  onChange={(e) =>
                    setForm({ ...form, valorAbonado: e.target.value })
                  }
                  className="w-40 bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm disabled:opacity-60 disabled:cursor-not-allowed"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Máximo: {formatCurrency(totalFinal)}.
                  {editingId ? " Los pagos existentes se editan desde el historial." : ""}
                </p>
                {!editingId && (parseFloat(form.valorAbonado) || 0) > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2 max-w-2xl">
                    <label className="block text-xs font-medium text-muted-foreground">
                      Fecha del abono inicial (igual a la factura)
                      <input
                        type="date"
                        value={form.fechaFactura}
                        disabled
                        className="w-full mt-1 bg-muted border border-border px-3 py-2 rounded-xl text-sm"
                        aria-label="Fecha del abono inicial, igual a la fecha de factura"
                      />
                    </label>
                    <input
                      type="text"
                      placeholder="No. Remisión / REF"
                      value={form.abonoInicialRef}
                      onChange={(e) => setForm({ ...form, abonoInicialRef: e.target.value.slice(0, 35) })}
                      className="bg-background border border-border px-3 py-2 rounded-xl text-sm"
                    />
                    <select
                      value={form.abonoInicialFormaPago}
                      onChange={(e) => setForm({ ...form, abonoInicialFormaPago: e.target.value })}
                      className="bg-background border border-border px-3 py-2 rounded-xl text-sm"
                    >
                      <option value="efectivo">Efectivo</option>
                      <option value="cuenta_ernesto">Cuenta Ernesto</option>
                      <option value="cuenta_olga">Cuenta Olga</option>
                      <option value="cuenta_juan">Cuenta Juan</option>
                    </select>
                  </div>
                )}
              </div>

              {/* IVA */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 bg-muted/30 border border-border rounded-xl px-4 py-3">
                <label
                  className={`flex items-center gap-2 text-sm font-medium ${editingId && editingHasAbonos ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                >
                  <input
                    type="checkbox"
                    checked={aplicaIva}
                    onChange={(e) => setAplicaIva(e.target.checked)}
                    disabled={!!(editingId && editingHasAbonos)}
                    className="w-4 h-4 accent-primary disabled:cursor-not-allowed"
                  />
                  Aplicar IVA (19%)
                </label>
                {editingId && editingHasAbonos && (
                  <p className="text-xs text-amber-500">
                    IVA no editable — el crédito ya tiene pagos registrados
                  </p>
                )}
                {aplicaIva && (
                  <p className="text-xs text-muted-foreground">
                    Subtotal {formatCurrency(baseTotal)} + IVA{" "}
                    {formatCurrency(ivaValor)} ={" "}
                    <span className="font-bold text-primary">
                      {formatCurrency(totalFinal)}
                    </span>
                  </p>
                )}
              </div>

              {/* Observación general */}
              <div>
                <label className="block text-sm font-medium text-muted-foreground mb-1">
                  Observación general (opcional)
                </label>
                <textarea
                  rows={2}
                  placeholder="Notas sobre el crédito, condiciones especiales, etc."
                  value={form.descripcion}
                  onChange={(e) =>
                    setForm({ ...form, descripcion: e.target.value })
                  }
                  className="w-full bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm resize-none"
                />
              </div>

              <div className="flex gap-3 justify-end border-t border-border pt-4">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-5 py-2.5 bg-muted text-foreground rounded-xl font-medium text-sm hover:bg-muted/80"
                >
                  Cerrar
                </button>
                <button
                  onClick={handleGuardar}
                  disabled={
                    crearMutation.isPending || actualizarMutation.isPending
                  }
                  className="px-6 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium text-sm hover:bg-primary/90 shadow-md"
                >
                  {crearMutation.isPending || actualizarMutation.isPending
                    ? "Guardando..."
                    : `${editingId ? "Actualizar" : "Guardar"} — ${formatCurrency(totalFinal)}`}
                </button>
              </div>
            </div>
            </div>
              </section>
          </div>
        )}

        {/* Pendientes grouped by month */}
        {isLoading ? (
          <div className="text-center py-8 text-muted-foreground text-sm">
            Cargando créditos...
          </div>
        ) : pendientes.length === 0 ? (
          <div className="text-center py-12 bg-card rounded-2xl border border-border">
            <p className="text-muted-foreground text-sm">
              {hayFiltros
                ? "Sin resultados para los filtros aplicados."
                : "No hay créditos pendientes. ✓"}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {porMes.map(({ mes, label, items }) => (
              <div key={mes}>
                <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-destructive inline-block"></span>
                  {label} ({items.length})
                </h2>
                <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                  {items.map((c) => (
                    <div
                      key={c.id}
                      className="bg-card border border-destructive/30 rounded-2xl p-5 shadow-md flex flex-col"
                    >
                      <div className="flex justify-between items-start mb-2">
                        <div className="min-w-0">
                          <h3 className="font-bold text-foreground truncate">
                            {c.nombreCliente}
                          </h3>
                          {c.concepto && (
                            <p className="text-xs font-mono text-primary">
                              {c.concepto}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground">
                            {new Date(
                              c.fechaFactura + "T12:00:00",
                            ).toLocaleDateString("es-CO")}
                            {c.placaVehiculo ? ` · ${c.placaVehiculo}` : ""}
                          </p>
                          <p className="text-xs text-destructive">
                            Mora: {formatearMora(diasVencidos(c.fechaFactura))}
                          </p>
                        </div>
                        <div className="flex gap-1.5 flex-shrink-0 ml-2">
                          {(c as any)._pendiente ? (
                            <span
                              className="text-[10px] text-amber-400 font-medium whitespace-nowrap"
                              title="Guardado local, esperando sincronizar"
                            >
                              ⏳ Pendiente
                            </span>
                          ) : (
                            <>
                              <button
                                onClick={() => openEdit(c)}
                                className="p-1 text-muted-foreground hover:text-primary rounded-lg"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleEliminar(c.id)}
                                className="p-1 text-muted-foreground hover:text-destructive rounded-lg"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="text-sm space-y-1 flex-1">
                        <div className="flex justify-between border-t border-border/50 pt-1.5 mt-1">
                          <span className="text-xs text-muted-foreground">
                            Total:
                          </span>
                          <span className="text-xs font-medium">
                            {formatCurrency(c.valorCredito)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-xs text-muted-foreground">
                            Abonado:
                          </span>
                          <span className="text-xs text-green-500 font-medium">
                            {formatCurrency(c.valorAbonado)}
                          </span>
                        </div>
                        <div className="flex justify-between border-t border-border font-bold pt-1.5">
                          <span>Saldo:</span>
                          <span className="text-destructive">
                            {formatCurrency(c.valorRestante)}
                          </span>
                        </div>
                      </div>

                      {/* Product lines */}
                      {c.lineas.length > 0 && (
                        <div className="mt-3 bg-background rounded-lg border border-border/50 p-2.5 space-y-1">
                          {c.lineas.map((l: any) => (
                            <div
                              key={l.id}
                              className="flex items-center justify-between text-xs gap-2"
                            >
                              <span className="truncate text-foreground">
                                {l.cantidad} × {l.productoNombre}
                              </span>
                              <span
                                className={`shrink-0 ${l.valorRestante <= 0 ? "text-green-500" : "text-muted-foreground"}`}
                              >
                                {l.valorRestante <= 0
                                  ? "✓ Pagado"
                                  : formatCurrency(l.valorRestante)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Payment history */}
                      {c.abonos && c.abonos.length > 0 && (
                        <div className="mt-3">
                          <button
                            onClick={() => toggleExpandAbonos(c.id)}
                            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary transition-colors w-full"
                          >
                            <Clock className="w-3 h-3" />
                            Ver historial de pagos ({c.abonos.length})
                            {expandedAbonos.has(c.id) ? (
                              <ChevronUp className="w-3 h-3 ml-auto" />
                            ) : (
                              <ChevronDown className="w-3 h-3 ml-auto" />
                            )}
                          </button>
                          {expandedAbonos.has(c.id) && (
                            <div className="mt-2 space-y-1 animate-in fade-in">
                              {c.abonos.map((a: any) => (
                                <div
                                  key={a.id}
                                  className="flex justify-between items-center text-xs bg-muted/30 px-2 py-1.5 rounded-lg gap-2"
                                >
                                  <span className="text-muted-foreground shrink-0">
                                    {new Date(
                                      a.fecha + "T12:00:00",
                                    ).toLocaleDateString("es-CO")}
                                  </span>
                                  <span className="font-medium text-green-500 flex-1 text-right">
                                    +{formatCurrency(a.valorTotal)}
                                  </span>
                                  <div className="flex gap-0.5 shrink-0">
                                    <button
                                      title="Editar pago"
                                      onClick={() => {
                                        setShowPay(c.id);
                                        setEditingAbonoId(a.id);
                                        setAbono(String(a.valorTotal));
                                        setLineasSeleccionadas(selectPaymentLinesForAmount(
                                          Number(a.valorTotal),
                                          c.lineas.map((linea: any) => ({
                                            lineId: linea.id,
                                            remaining: linea.valorRestante + Number(
                                              a.lineas?.find((detalle: any) => detalle.lineaId === linea.id)?.valor || 0,
                                            ),
                                          })),
                                        ));
                                        setExpandedAbonos((s) => {
                                          const n = new Set(s);
                                          n.delete(c.id);
                                          return n;
                                        });
                                      }}
                                      className="p-1 text-muted-foreground hover:text-primary rounded transition-colors"
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </button>
                                    <button
                                      title="Eliminar pago"
                                      onClick={() =>
                                        setConfirmarCancelarPago({
                                          creditoId: c.id,
                                          abonoId: a.id,
                                          monto: a.valorTotal,
                                          fecha: a.fecha,
                                        })
                                      }
                                      disabled={eliminarAbonoMutation.isPending}
                                      className="p-1 text-muted-foreground hover:text-destructive rounded transition-colors"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Abono section */}
                      {showPay === c.id ? (
                        <div className="min-w-0 overflow-hidden bg-background rounded-xl p-3 border border-border mt-3 animate-in fade-in">
                          <h4 className="text-xs font-semibold mb-2 text-foreground">
                            {editingAbonoId !== null
                              ? "✏️ Editar Pago"
                              : "Registrar Abono"}
                          </h4>
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            max={getMaximumPayment(c.valorCredito, c.valorAbonado, c.abonos?.find((pago: any) => pago.id === editingAbonoId)?.valorTotal || 0)}
                            placeholder={
                              editingAbonoId !== null
                                ? "Nuevo valor"
                                : `Máx ${formatCurrency(c.valorRestante)}`
                            }
                            value={abono}
                                      onChange={(e) => cambiarMontoAbono(c, e.target.value)}
                            className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm mb-2 focus:ring-1 focus:ring-primary outline-none"
                          />
                          <select
                            value={abonoFormaPago}
                            onChange={(e) => setAbonoFormaPago(e.target.value)}
                            className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm mb-2 focus:ring-1 focus:ring-primary outline-none"
                          >
                            <option value="efectivo">Efectivo</option>
                            <option value="cuenta_ernesto">
                              Cuenta Ernesto
                            </option>
                            <option value="cuenta_olga">Cuenta Olga</option>
                            <option value="cuenta_juan">Cuenta Juan</option>
                          </select>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
                            <label className="block text-xs font-medium text-muted-foreground">
                              Seleccione fecha de pago
                              <input
                                type="date"
                                value={abonoFecha}
                                onChange={(e) => setAbonoFecha(e.target.value)}
                                className="w-full mt-1 bg-card border border-border rounded-lg px-3 py-2 text-sm"
                                aria-label="Seleccione fecha de pago"
                                required
                              />
                            </label>
                            <input
                              type="text"
                              placeholder="No. Remisión / REF"
                              value={abonoRef}
                              onChange={(e) => setAbonoRef(e.target.value.slice(0, 35))}
                              className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm"
                            />
                          </div>
                          <p className="text-[10px] text-muted-foreground mb-2">
                            Selecciona el/los producto(s) a pagar:
                          </p>
                          {c.lineas.length > 0 ? (
                            c.lineas.map((l: any) => {
                              const disponible = balancesPago(c).find(
                                (balance: any) => balance.lineId === l.id,
                              )?.remaining || 0;
                              const asignacion = obtenerAsignacionesAbono(c).find(
                                (linea) => linea.lineId === l.id,
                              );
                              return (
                                <label
                                  key={l.id}
                                  className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 text-xs cursor-pointer py-1 border-b border-border/30 last:border-0"
                                >
                                  <span className="flex min-w-0 items-start gap-1.5">
                                    <input
                                      type="checkbox"
                                      checked={lineasSeleccionadas.includes(
                                        l.id,
                                      )}
                                      disabled={balancesPago(c).find((balance: any) => balance.lineId === l.id)?.remaining <= 0}
                                      onChange={() => alternarLineaSeleccionada(c, l.id)}
                                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                                    />
                                    <span className="min-w-0 flex-1 break-words">
                                      {l.cantidad} × {l.productoNombre}
                                      {asignacion
                                        ? renderDetalleAsignacion(c, l, asignacion.value)
                                        : lineasSeleccionadas.includes(l.id) && Number(abono) > 0
                                          ? <span className="block text-[10px] text-muted-foreground">No se aplica con este monto y orden.</span>
                                          : null}
                                    </span>
                                  </span>
                                  <span
                                    className={`shrink-0 whitespace-nowrap text-right text-xs ${disponible <= 0 ? "text-green-500" : "text-muted-foreground"}`}
                                  >
                                    {asignacion
                                      ? formatCurrency(asignacion.value)
                                      : disponible <= 0
                                      ? "Pagado"
                                      : formatCurrency(disponible)}
                                  </span>
                                </label>
                              );
                            })
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              Edita el crédito para agregar productos.
                            </p>
                          )}
                          {renderResumenAbono(c)}
                          <div className="flex gap-2 mt-3">
                            <button
                              onClick={resetPay}
                              className="flex-1 py-1.5 bg-muted text-foreground rounded-lg text-xs font-medium"
                            >
                              Cancelar
                            </button>
                            <button
                              onClick={() => handleAbono(c)}
                              disabled={
                                abonarMutation.isPending ||
                                editarAbonoMutation.isPending ||
                                !puedeConfirmarAbono(c)
                              }
                              className="flex-1 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-medium"
                            >
                              {abonarMutation.isPending ||
                              editarAbonoMutation.isPending
                                ? "..."
                                : editingAbonoId !== null
                                  ? "Guardar Cambios"
                                  : "Confirmar Pago"}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          onClick={() => {
                            setShowPay(c.id);
                            setAbono("");
                            setLineasSeleccionadas([]);
                            setEditingAbonoId(null);
                          }}
                          className="w-full mt-3 py-2 bg-secondary text-secondary-foreground rounded-xl font-medium border border-border text-sm hover:bg-secondary/80 transition-colors"
                        >
                          Abonar / Pagar
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Confirmar Cancelar Pago */}
        {confirmarCancelarPago && (
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[90] flex items-center justify-center p-4"
          >
            <div
              className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-bold text-foreground">
                Cancelar este pago
              </h3>
              <p className="text-sm text-muted-foreground">
                Vas a cancelar el pago de{" "}
                <strong className="text-foreground">
                  {formatCurrency(confirmarCancelarPago.monto)}
                </strong>{" "}
                registrado el {confirmarCancelarPago.fecha}. La línea
                correspondiente{" "}
                <strong className="text-foreground">
                  volverá a aparecer como pendiente de pago
                </strong>
                , y esta venta se eliminará de Ventas Diarias.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={confirmarYEliminarAbono}
                  className="flex-1 px-4 py-2 bg-destructive text-destructive-foreground rounded-xl font-medium text-sm"
                >
                  Sí, cancelar pago
                </button>
                <button
                  onClick={() => setConfirmarCancelarPago(null)}
                  className="px-4 py-2 bg-muted text-foreground rounded-xl font-medium border border-border text-sm"
                >
                  No, mantener
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Pagados */}
        {pagados.length > 0 && (
          <div>
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-green-500 inline-block"></span>
              Pagados al 100% ({pagados.length})
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
              {pagados.map((c) => (
                <div
                  key={c.id}
                  className="bg-card border border-green-500/30 rounded-xl p-4 flex flex-col gap-2"
                >
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="font-medium text-foreground">
                        {c.nombreCliente}
                      </p>
                      {c.concepto && (
                        <p className="text-xs font-mono text-muted-foreground">
                          {c.concepto}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {new Date(
                          c.fechaFactura + "T12:00:00",
                        ).toLocaleDateString("es-CO")}{" "}
                        · {formatCurrency(c.valorCredito)}
                      </p>
                    </div>
                    <div className="flex gap-1 flex-shrink-0 items-center">
                      <span className="text-xs text-green-500 font-bold bg-green-500/10 px-2 py-0.5 rounded-full">
                        Pagado ✓
                      </span>
                      {(c as any)._pendiente ? (
                        <span
                          className="text-[10px] text-amber-400 font-medium whitespace-nowrap"
                          title="Guardado local, esperando sincronizar"
                        >
                          ⏳ Pendiente
                        </span>
                      ) : (
                        <>
                          <button
                            onClick={() => openEdit(c)}
                            className="p-1 text-muted-foreground hover:text-primary rounded-lg"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleEliminar(c.id)}
                            className="p-1 text-muted-foreground hover:text-destructive rounded-lg"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {c.abonos && c.abonos.length > 0 && (
                    <div className="mt-1">
                      <button
                        onClick={() => toggleExpandAbonos(c.id)}
                        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary transition-colors w-full"
                      >
                        <Clock className="w-3 h-3" />
                        Historial de pagos ({c.abonos.length})
                        {expandedAbonos.has(c.id) ? (
                          <ChevronUp className="w-3 h-3 ml-auto" />
                        ) : (
                          <ChevronDown className="w-3 h-3 ml-auto" />
                        )}
                      </button>
                      {expandedAbonos.has(c.id) && (
                        <div className="mt-1.5 space-y-1 animate-in fade-in">
                          {c.abonos.map((a: any) => (
                            <div
                              key={a.id}
                              className="flex justify-between items-center text-xs bg-muted/30 px-2 py-1.5 rounded-lg gap-2"
                            >
                              <span className="text-muted-foreground shrink-0">
                                {new Date(
                                  a.fecha + "T12:00:00",
                                ).toLocaleDateString("es-CO")}
                              </span>
                              <span className="font-medium text-green-500 flex-1 text-right">
                                +{formatCurrency(a.valorTotal)}
                              </span>
                              <div className="flex gap-0.5 shrink-0">
                                <button
                                  title="Editar pago"
                                  onClick={() => {
                                    setShowPay(c.id);
                                    setEditingAbonoId(a.id);
                                    setAbono(String(a.valorTotal));
                                    setLineasSeleccionadas(selectPaymentLinesForAmount(
                                      Number(a.valorTotal),
                                      c.lineas.map((linea: any) => ({
                                        lineId: linea.id,
                                        remaining: linea.valorRestante + Number(
                                          a.lineas?.find((detalle: any) => detalle.lineaId === linea.id)?.valor || 0,
                                        ),
                                      })),
                                    ));
                                    setExpandedAbonos((s) => {
                                      const n = new Set(s);
                                      n.delete(c.id);
                                      return n;
                                    });
                                  }}
                                  className="p-1 text-muted-foreground hover:text-primary rounded transition-colors"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                                <button
                                  title="Eliminar pago"
                                  onClick={() =>
                                    setConfirmarCancelarPago({
                                      creditoId: c.id,
                                      abonoId: a.id,
                                      monto: a.valorTotal,
                                      fecha: a.fecha,
                                    })
                                  }
                                  disabled={eliminarAbonoMutation.isPending}
                                  className="p-1 text-muted-foreground hover:text-destructive rounded transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {/* Panel de abono/editar también disponible en pagados */}
                  {showPay === c.id && (
                    <div className="min-w-0 overflow-hidden bg-background rounded-xl p-3 border border-border mt-2 animate-in fade-in">
                      <h4 className="text-xs font-semibold mb-2 text-foreground">
                        {editingAbonoId !== null
                          ? "✏️ Editar Pago"
                          : "Registrar Abono"}
                      </h4>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        max={getMaximumPayment(c.valorCredito, c.valorAbonado, c.abonos?.find((pago: any) => pago.id === editingAbonoId)?.valorTotal || 0)}
                        placeholder={
                          editingAbonoId !== null ? "Nuevo valor" : "Valor"
                        }
                        value={abono}
                        onChange={(e) => cambiarMontoAbono(c, e.target.value)}
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm mb-2 focus:ring-1 focus:ring-primary outline-none"
                      />
                      <select
                        value={abonoFormaPago}
                        onChange={(e) => setAbonoFormaPago(e.target.value)}
                        className="w-full bg-card border border-border rounded-lg px-3 py-2 text-sm mb-2 focus:ring-1 focus:ring-primary outline-none"
                      >
                        <option value="efectivo">Efectivo</option>
                        <option value="cuenta_ernesto">Cuenta Ernesto</option>
                        <option value="cuenta_olga">Cuenta Olga</option>
                        <option value="cuenta_juan">Cuenta Juan</option>
                      </select>
                      <p className="text-[10px] text-muted-foreground mb-2">
                        Selecciona los productos:
                      </p>
                      {c.lineas.map((l: any) => {
                        const tope = balancesPago(c).find(
                          (balance: any) => balance.lineId === l.id,
                        )?.remaining || 0;
                        const asignacion = obtenerAsignacionesAbono(c).find(
                          (linea) => linea.lineId === l.id,
                        );
                        return (
                          <label
                            key={l.id}
                            className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 text-xs cursor-pointer py-1 border-b border-border/30 last:border-0"
                          >
                            <span className="flex min-w-0 items-start gap-1.5">
                              <input
                                type="checkbox"
                                checked={lineasSeleccionadas.includes(l.id)}
                                disabled={balancesPago(c).find((balance: any) => balance.lineId === l.id)?.remaining <= 0}
                                onChange={() => alternarLineaSeleccionada(c, l.id)}
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                              />
                              <span className="min-w-0 flex-1 break-words">
                                {l.cantidad} × {l.productoNombre}
                                {asignacion
                                  ? renderDetalleAsignacion(c, l, asignacion.value)
                                  : lineasSeleccionadas.includes(l.id) && Number(abono) > 0
                                    ? <span className="block text-[10px] text-muted-foreground">No se aplica con este monto y orden.</span>
                                    : null}
                              </span>
                            </span>
                            <span className="shrink-0 whitespace-nowrap text-right text-muted-foreground">
                              {asignacion ? formatCurrency(asignacion.value) : formatCurrency(tope)}
                            </span>
                          </label>
                        );
                      })}
                      {renderResumenAbono(c)}
                      <div className="flex gap-2 mt-3">
                        <button
                          onClick={resetPay}
                          className="flex-1 py-1.5 bg-muted text-foreground rounded-lg text-xs font-medium"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={() => handleAbono(c)}
                          disabled={editarAbonoMutation.isPending || !puedeConfirmarAbono(c)}
                          className="flex-1 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-medium"
                        >
                          {editarAbonoMutation.isPending
                            ? "..."
                            : "Guardar Cambios"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <ConfirmDeleteDialog
        open={deleteCreditoId !== null}
        description="El crédito y sus líneas se eliminarán de forma permanente."
        onCancel={() => setDeleteCreditoId(null)}
        onConfirm={() => { if (deleteCreditoId !== null) eliminarMutation.mutate({ id: deleteCreditoId }, { onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/creditos"] }); setDeleteCreditoId(null); } }); }}
        confirming={eliminarMutation.isPending}
      />
    </Layout>
  );
}
