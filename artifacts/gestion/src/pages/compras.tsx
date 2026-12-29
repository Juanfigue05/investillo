import { useState, useRef, useEffect, useMemo, useDeferredValue } from "react";
import { Layout } from "@/components/Layout";
import {
  useGetCompras,
  useActualizarCompra,
  useCrearCompra,
  useCrearProducto,
  useEliminarCompra,
  useGetInventario,
} from "@workspace/api-client-react";
import {
  coincideConTerminosBusqueda,
  crearTerminosBusqueda,
  fechaHoyColombia,
  formatCurrency,
  formatCurrencyDecimal,
  normalizarTextoBusqueda,
  parseNumberCO,
} from "@/lib/utils";
import {
  PackageCheck,
  Truck,
  Plus,
  X,
  Printer,
  ChevronDown,
  ChevronUp,
  Search,
  Check,
  SlidersHorizontal,
  Pencil,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { encolarOperacion, esFalloDeRed, obtenerIdOperacionOffline } from "@/lib/offline-db";
import { toast } from "@/hooks/use-toast";
import {
  esOperacionEncoladaOffline,
  esOperacionOfflineNoGuardada,
  leerRespuestaApi,
} from "@/lib/respuesta-api";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import {
  cargarIdsRecientes,
  guardarIdReciente,
} from "@/lib/recent-options";
import {
  clasificarTipoCompra,
  compararComprasPorExistenciasYNombre,
  TIPOS_COMPRA,
} from "@/lib/grupos-compras";
import { alternarSeleccionEnGrupo } from "@/lib/compras-seleccion";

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

interface LlegadaForm {
  cantidadLocal: string;
  cantidadBodega: string;
  nuevoPrecioCompra: string;
  nuevoPrecioVentaSinIva: string;
  tieneIva: boolean;
  proveedor: string;
  fechaLlegada: string;
}

interface CorreccionLoteForm {
  cantidadLocal: string;
  cantidadBodega: string;
  precioCompra: string;
  precioVenta: string;
}

interface PrecioConfirmModal {
  compra: any;
  form: LlegadaForm;
  precioCompraAnterior: number;
  precioVentaAnterior: number;
  precioCompraNuevo: number;
  precioVentaNuevo: number;
}

const API = "/api";

interface ProductoNuevoCompra {
  nombre: string;
  codigo: string;
  tipo: string;
  marca: string;
  referencia: string;
  precioCompra: string;
  precioVentaSinIva: string;
}

function formatearDineroCampo(value: string) {
  const numero = parseNumberCO(value);
  if (!value.trim() || !Number.isFinite(numero)) return value;
  const formateado = new Intl.NumberFormat("es-CO", {
    maximumFractionDigits: 2,
  }).format(numero);
  return Math.abs(numero) >= 1_000_000
    ? formateado.replace(".", "'")
    : formateado;
}

function necesitaConfirmacionNumero(value: string) {
  const limpio = value.replace(/[\s'$]/g, "");
  const partes = limpio.split(".");
  return !limpio.includes(",") && partes.length === 2 && partes[1].length === 3;
}

function agruparPorAnioMes(llegadas: any[]) {
  const porAnio = new Map<string, Map<string, any[]>>();
  for (const c of llegadas) {
    if (!c.fechaLlegada) continue;
    const [anio, mes] = c.fechaLlegada.split("-");
    if (!porAnio.has(anio)) porAnio.set(anio, new Map());
    const meses = porAnio.get(anio)!;
    if (!meses.has(mes)) meses.set(mes, []);
    meses.get(mes)!.push(c);
  }
  for (const meses of porAnio.values()) {
    for (const items of meses.values()) {
      items.sort((a, b) => b.fechaLlegada.localeCompare(a.fechaLlegada));
    }
  }
  return [...porAnio.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([anio, meses]) => ({
      anio,
      meses: [...meses.entries()].sort((a, b) => b[0].localeCompare(a[0])),
    }));
}

const NOMBRES_MES = [
  "",
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const MAX_VISIBLE_PRODUCTOS = 50;

function ProductoAutocomplete({
  productos,
  comprasExistentes,
  onSelect,
  onCreateNew,
  selectedId,
  incluirProductosConCompraPendiente = false,
}: {
  productos: any[];
  comprasExistentes: any[];
  onSelect: (id: number | null) => void;
  onCreateNew?: (nombre: string) => void;
  selectedId?: number | null;
  incluirProductosConCompraPendiente?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<any | null>(null);
  const [limiteResultados, setLimiteResultados] = useState(MAX_VISIBLE_PRODUCTOS);
  const queryDiferida = useDeferredValue(query);
  const [idsRecientes, setIdsRecientes] = useState(() =>
    cargarIdsRecientes("compras-productos-recientes"),
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const [loteFecha, setLoteFecha] = useState(fechaHoyColombia());

  useEffect(() => {
    if (selectedId === undefined || selectedId === null) return;
    const producto = productos.find((item) => item.id === selectedId);
    if (producto) {
      setSelected(producto);
      setQuery(producto.nombre);
    }
  }, [productos, selectedId]);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const idsConCompraPendiente = useMemo(
    () => new Set(
      comprasExistentes
        .filter((compra) => compra.estado === "pendiente")
        .map((compra) => compra.productoId),
    ),
    [comprasExistentes],
  );
  const productosIndexados = useMemo(
    () => productos.map((producto) => ({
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
  const terminosBusqueda = useMemo(
    () => crearTerminosBusqueda(queryDiferida),
    [queryDiferida],
  );
  const posicionesRecientes = useMemo(
    () => new Map(idsRecientes.map((id, indice) => [id, indice])),
    [idsRecientes],
  );
  const { filtered, existeProductoConCoincidencia } = useMemo(() => {
    if (!open) return { filtered: [] as any[], existeProductoConCoincidencia: false };
    const coincidenciasRecientes: any[] = [];
    const coincidenciasRestantes: any[] = [];
    let existe = false;

    for (const { producto, texto } of productosIndexados) {
      if (!coincideConTerminosBusqueda(terminosBusqueda, texto)) continue;
      existe = true;
      if (!incluirProductosConCompraPendiente && idsConCompraPendiente.has(producto.id)) {
        continue;
      }
      if (posicionesRecientes.has(String(producto.id))) coincidenciasRecientes.push(producto);
      else coincidenciasRestantes.push(producto);
    }

    coincidenciasRecientes.sort((a, b) =>
      posicionesRecientes.get(String(a.id))! - posicionesRecientes.get(String(b.id))!,
    );
    return {
      filtered: [...coincidenciasRecientes, ...coincidenciasRestantes],
      existeProductoConCoincidencia: existe,
    };
  }, [
    open,
    productosIndexados,
    terminosBusqueda,
    incluirProductosConCompraPendiente,
    idsConCompraPendiente,
    posicionesRecientes,
  ]);
  const resultadosAlDia = queryDiferida === query;
  const productosVisibles = resultadosAlDia ? filtered.slice(0, limiteResultados) : [];
  const actualizarQuery = (valor: string) => {
    setQuery(valor);
    setLimiteResultados(MAX_VISIBLE_PRODUCTOS);
  };

  const handleSelect = (p: any) => {
    setSelected(p);
    actualizarQuery(p.nombre);
    setOpen(false);
    setIdsRecientes((actuales) =>
      guardarIdReciente("compras-productos-recientes", String(p.id), actuales),
    );
    onSelect(p.id);
  };

  const handleClear = () => {
    setSelected(null);
    actualizarQuery("");
    setOpen(false);
    onSelect(null);
  };

  return (
    <div ref={containerRef} className="relative flex-1">
      <div className="relative">
        <input
          type="text"
          placeholder="Buscar por nombre, código, referencia, tipo o marca..."
          value={query}
          onChange={(e) => {
            actualizarQuery(e.target.value);
            setSelected(null);
            onSelect(null);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          className="w-full bg-background border border-border px-4 py-2.5 rounded-xl focus:ring-2 focus:ring-primary outline-none text-sm pr-8"
        />
        {(query || selected) && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      {open && (query.trim().length > 0 || idsRecientes.length > 0) && (
        <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-card border border-border rounded-xl shadow-2xl overflow-hidden max-h-[60vh] overflow-y-auto">
          {!resultadosAlDia ? (
            <p className="p-3 text-center text-sm text-muted-foreground">Buscando...</p>
          ) : filtered.length === 0 ? (
            <div className="p-3 text-center">
              <p className="text-muted-foreground text-sm">
                {!query.trim()
                  ? "No hay productos disponibles para agregar."
                  : existeProductoConCoincidencia
                  ? `Ya hay un pedido pendiente para el producto "${query}".`
                  : `Sin resultados para "${query}"`}
              </p>
              {query.trim() && onCreateNew && !existeProductoConCoincidencia && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setOpen(false);
                    onCreateNew(query.trim());
                  }}
                  className="mt-2 inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  <Plus className="h-4 w-4" />
                  Crear producto y agregar a Compras
                </button>
              )}
            </div>
          ) : (
            <>
            <p className="sticky top-0 z-10 bg-card px-4 py-1 text-[10px] text-muted-foreground border-b border-border">
              {filtered.length > productosVisibles.length
                ? `Mostrando ${productosVisibles.length} de ${filtered.length} resultados`
                : `${filtered.length} resultado${filtered.length === 1 ? "" : "s"}`}
              {filtered.some((producto) => idsRecientes.includes(String(producto.id))) && " · usados recientemente primero"}
            </p>
            {productosVisibles.map((p) => {
              const detalle = [p.tipo, p.marca, p.referencia ? `Ref: ${p.referencia}` : ""]
                .filter(Boolean)
                .join(" · ");
              return (
                <button
                  key={p.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(p);
                  }}
                  className="w-full text-left px-4 py-2.5 hover:bg-muted transition-colors border-b border-border/50 last:border-0"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground text-sm truncate">
                        {p.nombre}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {detalle ? `${detalle} / ` : ""}{p.codigo}
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground shrink-0">
                      Stock: {p.stockActual}
                    </span>
                  </div>
                </button>
              );
            })}
            {productosVisibles.length < filtered.length && (
              <button
                type="button"
                onClick={() => setLimiteResultados((actual) => actual + MAX_VISIBLE_PRODUCTOS)}
                className="w-full border-t border-border px-4 py-2.5 text-sm font-medium text-primary hover:bg-muted"
              >
                Mostrar más resultados
              </button>
            )}
            </>
          )}
        </div>
      )}
      {selected && (
        <div className="mt-1.5 px-3 py-1.5 bg-primary/10 border border-primary/30 rounded-lg text-xs text-primary font-medium">
          ✓ {selected.nombre} [{selected.codigo}]
        </div>
      )}
    </div>
  );
}

export default function Compras() {
  const { data: compras, isLoading } = useGetCompras();
  const { data: productos } = useGetInventario();
  const queryClient = useQueryClient();

  const actualizarMutation = useActualizarCompra();
  const crearMutation = useCrearCompra();
  const crearProductoMutation = useCrearProducto();
  const eliminarMutation = useEliminarCompra();
  const [modoPendientes, setModoPendientes] = useState<"todos" | "tipo" | "filtros">("todos");
  const [productoNuevoAbierto, setProductoNuevoAbierto] = useState(false);
  const [productoNuevoId, setProductoNuevoId] = useState<number | null>(null);
  const [errorProductoNuevo, setErrorProductoNuevo] = useState("");
  const [productoNuevo, setProductoNuevo] = useState<ProductoNuevoCompra>({
    nombre: "",
    codigo: "",
    tipo: "",
    marca: "",
    referencia: "",
    precioCompra: "",
    precioVentaSinIva: "",
  });

  const abrirCrearProducto = (nombre: string) => {
    setProductoNuevo({
      nombre,
      codigo: nombre,
      tipo: "",
      marca: "",
      referencia: "",
      precioCompra: "",
      precioVentaSinIva: "",
    });
    setProductoNuevoId(null);
    setErrorProductoNuevo("");
    setProductoNuevoAbierto(true);
  };

  const crearProductoYAgregarCompra = async () => {
    if (!navigator.onLine) {
      setErrorProductoNuevo("Conéctate a internet para crear el producto y generar el pedido.");
      return;
    }
    setErrorProductoNuevo("");
    let productoYaCreado = productoNuevoId !== null;
    try {
      let productoId = productoNuevoId;
      if (productoId === null) {
        const creado = await crearProductoMutation.mutateAsync({
          data: {
            nombre: productoNuevo.nombre.trim(),
            codigo: productoNuevo.codigo.trim(),
            tipo: productoNuevo.tipo.trim() || undefined,
            marca: productoNuevo.marca.trim() || undefined,
            referencia: productoNuevo.referencia.trim() || undefined,
            precioCompra: parseNumberCO(productoNuevo.precioCompra) || 0,
            precioVentaSinIva: parseNumberCO(productoNuevo.precioVentaSinIva) || 0,
            tieneIva: false,
            stockActual: 0,
            stockMinimo: 0,
          },
        });
        productoId = creado.id;
        productoYaCreado = true;
        setProductoNuevoId(productoId);
        await queryClient.invalidateQueries({ queryKey: ["/api/inventario"] });
      }

      await crearMutation.mutateAsync({ data: { productoId } });
      await queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
      setProductoNuevoAbierto(false);
      setProductoNuevoId(null);
      setShowAddForm(false);
      toast({ title: "Producto creado y agregado a Compras" });
    } catch (error) {
      const descripcion = productoYaCreado
        ? `El producto ya existe, pero no se pudo crear el pedido: ${error instanceof Error ? error.message : String(error)}`
        : error instanceof Error ? error.message : String(error);
      setErrorProductoNuevo(descripcion);
    }
  };

  const [printMenu, setPrintMenu] = useState(false);

  const handlePrintWithOrientation = (
    orientation: "portrait" | "landscape",
  ) => {
    const prev = document.getElementById("__print_page_size");
    if (prev) prev.remove();
    const s = document.createElement("style");
    s.id = "__print_page_size";
    s.textContent = `@page { size: ${orientation}; }`;
    document.head.appendChild(s);
    setPrintMenu(false);
    requestAnimationFrame(() => window.print());
  };

  const [llegadaOpen, setLlegadaOpen] = useState<number | null>(null);
  const [llegadaForm, setLlegadaForm] = useState<LlegadaForm>({
    nuevoPrecioCompra: "",
    nuevoPrecioVentaSinIva: "",
    tieneIva: false,
    proveedor: "",
    fechaLlegada: fechaHoyColombia(),
    cantidadLocal: "",
    cantidadBodega: "",
  });

  const [showAddForm, setShowAddForm] = useState(false);
  const [productoSeleccionado, setProductoSeleccionado] = useState<
    number | null
  >(null);
  const [precioConfirm, setPrecioConfirm] = useState<PrecioConfirmModal | null>(
    null,
  );
  const [seleccionadas, setSeleccionadas] = useState<number[]>([]);
  const [loteOpen, setLoteOpen] = useState(false);
  const [loteProveedor, setLoteProveedor] = useState("");
  const [loteFecha, setLoteFecha] = useState(fechaHoyColombia());
  const [loteDatos, setLoteDatos] = useState<
    Record<
      number,
      {
        cantidadRecibida: string;
        cantidadLocal: string;
        cantidadBodega: string;
        nuevoPrecioCompra: string;
        nuevoPrecioVentaSinIva: string;
      }
    >
  >({});
  const [procesandoLote, setProcesandoLote] = useState(false);
  const [llegadasSeleccionadas, setLlegadasSeleccionadas] = useState<number[]>([]);
  const [correccionLoteOpen, setCorreccionLoteOpen] = useState(false);
  const [correccionLoteProveedor, setCorreccionLoteProveedor] = useState("");
  const [correccionLoteDatos, setCorreccionLoteDatos] = useState<
    Record<number, CorreccionLoteForm>
  >({});
  const [guardandoCorreccionLote, setGuardandoCorreccionLote] = useState(false);
  const [editandoLlegadaId, setEditandoLlegadaId] = useState<number | null>(
    null,
  );
  const [editCantidadLocal, setEditCantidadLocal] = useState("");
  const [editCantidadBodega, setEditCantidadBodega] = useState("");
  const [editProveedor, setEditProveedor] = useState("");
  const [editPrecioCompra, setEditPrecioCompra] = useState("");
  const [editPrecioVenta, setEditPrecioVenta] = useState("");
  const [editProductoId, setEditProductoId] = useState<number | null>(null);
  const [editPrecioCompraAnterior, setEditPrecioCompraAnterior] = useState("");
  const [editPrecioVentaSinIvaAnterior, setEditPrecioVentaSinIvaAnterior] = useState("");
  const [editPrecioVentaConIvaAnterior, setEditPrecioVentaConIvaAnterior] = useState("");
  const [editTieneIvaAnterior, setEditTieneIvaAnterior] = useState(false);
  const [guardandoCorreccion, setGuardandoCorreccion] = useState(false);
  const [deleteCompraId, setDeleteCompraId] = useState<number | null>(null);

  useEffect(() => {
    setSeleccionadas((actuales) => actuales.filter((id) => pendientes.some((compra: any) => compra.id === id)));
  }, [compras]);
  useEffect(() => {
    setLlegadasSeleccionadas((actuales) =>
      actuales.filter((id) =>
        compras?.some((compra) => compra.id === id && compra.estado === "llegado"),
      ),
    );
  }, [compras]);

  const openLlegada = (compra: any) => {
    setLlegadaOpen(compra.id);
    const prod = productos?.find((p) => p.id === compra.productoId);
    setLlegadaForm({
      nuevoPrecioCompra: prod
        ? formatearDineroCampo(String(prod.precioCompra))
        : "",
      nuevoPrecioVentaSinIva: prod
        ? formatearDineroCampo(String(prod.precioVentaSinIva))
        : "",
      tieneIva: prod ? prod.tieneIva : false,
      proveedor: "",
      fechaLlegada: fechaHoyColombia(),
      cantidadLocal: "",
      cantidadBodega: "",
    });
  };

  const ejecutarLlegada = (
    compra: any,
    form: LlegadaForm,
    actualizarPrecioInventario: boolean,
  ) => {
    const cantidadRecibida =
      parseNumberCO(form.cantidadLocal) + parseNumberCO(form.cantidadBodega);
    const payloadLlegada = {
      fechaLlegada: form.fechaLlegada,
      estado: "llegado" as const,
      cantidadRecibida,
      cantidadLocal: form.cantidadLocal
        ? parseNumberCO(form.cantidadLocal)
        : undefined,
      cantidadBodega: form.cantidadBodega
        ? parseNumberCO(form.cantidadBodega)
        : undefined,
      nuevoPrecioCompra: form.nuevoPrecioCompra
        ? parseNumberCO(form.nuevoPrecioCompra)
        : undefined,
      nuevoPrecioVentaSinIva: form.nuevoPrecioVentaSinIva
        ? parseNumberCO(form.nuevoPrecioVentaSinIva)
        : undefined,
      tieneIva: form.tieneIva,
      proveedor: form.proveedor || undefined,
      actualizarPrecioInventario,
    };

    actualizarMutation.mutate(
      { id: compra.id, data: payloadLlegada },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
          queryClient.invalidateQueries({ queryKey: ["/api/inventario"] });
          queryClient.invalidateQueries({
            queryKey: ["/api/historial-precios"],
          });
          setLlegadaOpen(null);
          setPrecioConfirm(null);
        },
        onError: async (error) => {
          if (esOperacionEncoladaOffline(error)) {
            queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
            queryClient.invalidateQueries({ queryKey: ["/api/inventario"] });
            queryClient.invalidateQueries({
              queryKey: ["/api/historial-precios"],
            });
            setLlegadaOpen(null);
            setPrecioConfirm(null);
            return;
          }
          if (esOperacionOfflineNoGuardada(error)) return;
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
            tipo: "compra",
            metodo: "PUT",
            endpoint: `/compras/${compra.id}`,
            payload: payloadLlegada,
          });
          toast({
            title: "Guardado sin conexión",
            description:
              "Esta llegada de mercancía se sincronizará automáticamente cuando vuelva internet.",
          });
          setLlegadaOpen(null);
          setPrecioConfirm(null);
        },
      },
    );
  };

  const handleLlegada = (compra: any) => {
    const camposNumericos = [
      llegadaForm.nuevoPrecioCompra,
      llegadaForm.nuevoPrecioVentaSinIva,
      llegadaForm.cantidadLocal,
      llegadaForm.cantidadBodega,
    ].filter((valor) => necesitaConfirmacionNumero(valor));
    if (camposNumericos.length > 0) {
      const interpretaciones = camposNumericos
        .map((valor) => `${valor} -> ${formatCurrencyDecimal(parseNumberCO(valor))}`)
        .join("\n");
      if (!window.confirm(`Confirma cómo se interpretarán estos valores:\n\n${interpretaciones}`)) return;
    }
    const cantidadTotal =
      parseNumberCO(llegadaForm.cantidadLocal) +
      parseNumberCO(llegadaForm.cantidadBodega);
    if (cantidadTotal <= 0) {
      alert("Ingresa una cantidad en Local o Bodega");
      return;
    }

    // Check if prices were modified
    const prod = productos?.find((p) => p.id === compra.productoId);
    const pcNuevo = llegadaForm.nuevoPrecioCompra
      ? parseNumberCO(llegadaForm.nuevoPrecioCompra)
      : null;
    const pvNuevo = llegadaForm.nuevoPrecioVentaSinIva
      ? parseNumberCO(llegadaForm.nuevoPrecioVentaSinIva)
      : null;
    const pcActual = prod ? prod.precioCompra : 0;
    const pvSinIvaActual = prod ? prod.precioVentaSinIva : 0;

    const cambioPrecioCompra =
      pcNuevo !== null && Math.abs(pcNuevo - pcActual) > 0.01;
    const cambioPrecioVenta =
      pvNuevo !== null && Math.abs(pvNuevo - pvSinIvaActual) > 0.01;

    if (cambioPrecioCompra || cambioPrecioVenta) {
      // Show confirmation popup
      setPrecioConfirm({
        compra,
        form: { ...llegadaForm },
        precioCompraAnterior: pcActual,
        precioVentaAnterior: pvSinIvaActual,
        precioCompraNuevo: pcNuevo ?? pcActual,
        precioVentaNuevo: pvNuevo
          ? llegadaForm.tieneIva
            ? pvNuevo
            : pvNuevo
          : pvSinIvaActual,
      });
    } else {
      // No price change — just record (always writes to historial)
      ejecutarLlegada(compra, llegadaForm, true);
    }
  };

  const handleAddManual = () => {
    if (!productoSeleccionado) {
      alert("Selecciona un producto");
      return;
    }
    const payloadCompra = { productoId: productoSeleccionado };
    const prod = productos?.find((p: any) => p.id === productoSeleccionado);

    agregarFilaOptimista(queryClient, ["/api/compras"], {
      estado: "pendiente",
      productoId: productoSeleccionado,
      productoNombre: prod?.nombre || "Producto",
      productoCodigo: prod?.codigo || "",
      productoMarca: prod?.marca || null,
      stockMinimo: prod?.stockMinimo ?? 0,
      stockActual: prod?.stockActual ?? 0,
    });

    crearMutation.mutate(
      { data: payloadCompra },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
          setShowAddForm(false);
          setProductoSeleccionado(null);
        },
        onError: async (error) => {
          if (esOperacionEncoladaOffline(error)) {
            queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
            setShowAddForm(false);
            setProductoSeleccionado(null);
            return;
          }
          if (esOperacionOfflineNoGuardada(error)) return;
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
            tipo: "compra",
            metodo: "POST",
            endpoint: "/compras",
            payload: payloadCompra,
          });
          toast({
            title: "Guardado sin conexión",
            description:
              "Esta orden de compra se sincronizará automáticamente cuando vuelva internet.",
          });
          setShowAddForm(false);
          setProductoSeleccionado(null);
        },
      },
    );
  };

  const handleEliminar = (id: number) => {
    setDeleteCompraId(id);
  };

  const alternarSeleccionGrupo = (ids: number[]) => {
    setSeleccionadas((actuales) => alternarSeleccionEnGrupo(actuales, ids));
  };

  const pendientes = compras?.filter((c) => c.estado === "pendiente") || [];
  const llegados = compras?.filter((c) => c.estado === "llegado") || [];
  const abrirCorreccionLote = () => {
    const seleccionadas = llegados.filter((compra: any) =>
      llegadasSeleccionadas.includes(compra.id),
    );
    if (!seleccionadas.length) return;
    setCorreccionLoteProveedor(seleccionadas[0].proveedor || "");
    setCorreccionLoteDatos(Object.fromEntries(seleccionadas.map((compra: any) => [
      compra.id,
      {
        cantidadLocal: String(compra.cantidadLocalRecibida ?? compra.cantidadRecibida ?? 0),
        cantidadBodega: String(compra.cantidadBodegaRecibida ?? 0),
        precioCompra: String(compra.precioCompraRegistrado ?? 0),
        precioVenta: String(compra.precioVentaRegistrado ?? 0),
      },
    ])));
    setCorreccionLoteOpen(true);
  };
  const guardarCorreccionLote = async () => {
    const items = llegados
      .filter((compra: any) => llegadasSeleccionadas.includes(compra.id))
      .map((compra: any) => {
        const datos = correccionLoteDatos[compra.id];
        const cantidadLocal = parseNumberCO(datos?.cantidadLocal ?? "");
        const cantidadBodega = parseNumberCO(datos?.cantidadBodega ?? "");
        return {
          id: compra.id,
          cantidadLocal,
          cantidadBodega,
          cantidadRecibida: cantidadLocal + cantidadBodega,
          precioCompraRegistrado: parseNumberCO(datos?.precioCompra ?? ""),
          precioVentaRegistrado: parseNumberCO(datos?.precioVenta ?? ""),
        };
      });
    if (items.length > 100) {
      toast({
        title: "Demasiadas compras",
        description: "Corrige máximo 100 llegadas por lote.",
        variant: "destructive",
      });
      return;
    }
    if (
      !items.length ||
      items.some((item) =>
        !Number.isFinite(item.cantidadRecibida) ||
        item.cantidadRecibida <= 0 ||
        item.cantidadLocal < 0 ||
        item.cantidadBodega < 0 ||
        !Number.isFinite(item.precioCompraRegistrado) ||
        item.precioCompraRegistrado < 0 ||
        !Number.isFinite(item.precioVentaRegistrado) ||
        item.precioVentaRegistrado < 0
      )
    ) {
      toast({
        title: "Datos inválidos",
        description: "Revisa las cantidades y precios; cada llegada debe tener una cantidad mayor que cero.",
        variant: "destructive",
      });
      return;
    }

    setGuardandoCorreccionLote(true);
    try {
      const response = await fetch(`${API}/compras/lote-llegada/corregir`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Operation-Id": crypto.randomUUID(),
        },
        body: JSON.stringify({
          proveedor: correccionLoteProveedor,
          items,
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || `Error del servidor (${response.status})`);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/compras"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/inventario"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/historial-precios"] }),
      ]);
      setCorreccionLoteOpen(false);
      setLlegadasSeleccionadas([]);
      toast({
        title: "Llegadas corregidas",
        description: `Se actualizaron ${items.length} compras en una sola operación.`,
      });
    } catch (error) {
      toast({
        title: "No se pudo corregir el lote",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setGuardandoCorreccionLote(false);
    }
  };
  const totalCompraLote = seleccionadas.reduce((total, id) => {
    const datos = loteDatos[id];
    if (!datos) return total;
    const cantidad =
      parseNumberCO(datos.cantidadLocal || "0") +
      parseNumberCO(datos.cantidadBodega || "0");
    const precioCompra = parseNumberCO(datos.nuevoPrecioCompra || "0");
    return total + cantidad * precioCompra;
  }, 0);
  const [aniosAbiertos, setAniosAbiertos] = useState<Set<string>>(new Set());
  const [buscarPendientes, setBuscarPendientes] = useState("");
  const [buscarHistorial, setBuscarHistorial] = useState("");
  const [mesesAbiertos, setMesesAbiertos] = useState<Set<string>>(new Set());
  const [mesImprimir, setMesImprimir] = useState<string>("");

  const pendientesFiltrados = buscarPendientes.trim()
    ? pendientes.filter((c: any) => {
        const texto = buscarPendientes.trim().toLowerCase();
        return [c.productoNombre, c.productoCodigo, c.productoMarca]
          .filter(Boolean)
          .some((valor) => String(valor).toLowerCase().includes(texto));
      })
    : pendientes;

  const productosPorId = new Map((productos || []).map((producto) => [producto.id, producto]));
  const gruposPendientes: Array<{
    key: string;
    titulo: string;
    compras: typeof pendientesFiltrados;
  }> = (() => {
    if (modoPendientes === "tipo") {
      const porTipo = new Map<string, typeof pendientesFiltrados>();
      pendientesFiltrados.forEach((compra) => {
        const tipo = clasificarTipoCompra(productosPorId.get(compra.productoId)?.tipo);
        porTipo.set(tipo, [...(porTipo.get(tipo) ?? []), compra]);
      });
      const ordenTipos = [...TIPOS_COMPRA.map((grupo) => grupo.nombre), "Varios"];
      return [...porTipo.entries()]
        .sort(([a], [b]) => ordenTipos.indexOf(a) - ordenTipos.indexOf(b))
        .map(([titulo, items]) => ({ key: `tipo-${titulo}`, titulo, compras: items }));
    }

    if (modoPendientes === "filtros") {
      const categorias = [
        {
          key: "agotados",
          titulo: "Sin existencias",
          compras: pendientesFiltrados.filter((compra) => compra.stockActual <= 0),
        },
        {
          key: "bajos",
          titulo: "Stock bajo",
          compras: pendientesFiltrados.filter((compra) => compra.stockActual > 0 && compra.stockActual <= compra.stockMinimo),
        },
        {
          key: "suficientes",
          titulo: "Stock suficiente",
          compras: pendientesFiltrados.filter((compra) => compra.stockActual > compra.stockMinimo),
        },
      ];
      return categorias;
    }

    return [{ key: "todos", titulo: "Todos los pedidos", compras: pendientesFiltrados }];
  })().map((grupo) => ({
    ...grupo,
    compras: [...grupo.compras].sort(compararComprasPorExistenciasYNombre),
  }));

  const llegadosFiltrados = buscarHistorial.trim()
    ? llegados.filter((compra: any) =>
        [
          compra.productoNombre,
          compra.productoCodigo,
          compra.productoMarca,
          compra.proveedor,
        ]
          .filter(Boolean)
          .some((valor) =>
            String(valor).toLowerCase().includes(buscarHistorial.trim().toLowerCase()),
          ),
      )
    : llegados;
  const compraEnEdicion = compras?.find(
    (compra) => compra.id === editandoLlegadaId,
  );
  const productoOriginal = productos?.find(
    (producto) => producto.id === compraEnEdicion?.productoId,
  );
  const requiereRestauracionManual =
    compraEnEdicion !== undefined &&
    editProductoId !== null &&
    editProductoId !== compraEnEdicion.productoId &&
    !compraEnEdicion.tieneSnapshotPrecios;

  useEffect(() => {
    if (mesImprimir || !llegados.length) return;
    const claves = llegados
      .filter((c: any) => c.fechaLlegada)
      .map((c: any) => c.fechaLlegada.slice(0, 7));
    if (claves.length) setMesImprimir([...claves].sort().reverse()[0]);
  }, [llegados, mesImprimir]);

  return (
    <Layout>
      {/* Price change confirmation modal */}
      {loteOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[90] flex items-center justify-center p-4"
        >
          <div
            className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-5xl max-h-[94vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6 lg:p-8 space-y-5">
              <h2 className="text-lg font-bold text-foreground">
                Registrar llegada en lote
              </h2>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Proveedor (aplica a todos)
                </label>
                <input
                  value={loteProveedor}
                  onChange={(e) => setLoteProveedor(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Fecha de llegada (aplica a todos)
                </label>
                <input
                  type="date"
                  value={loteFecha}
                  onChange={(e) => setLoteFecha(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                />
              </div>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {seleccionadas.map((id) => {
                  const compra = pendientes.find((c: any) => c.id === id);
                  const producto = productos?.find((p: any) => p.id === compra?.productoId);
                  if (!compra) return null;
                  const datos = loteDatos[id] || {
                    cantidadRecibida: "",
                    cantidadLocal: "",
                    cantidadBodega: "",
                    nuevoPrecioCompra: "",
                    nuevoPrecioVentaSinIva: "",
                  };
                  const cantidadTotal =
                    parseNumberCO(datos.cantidadLocal) +
                    parseNumberCO(datos.cantidadBodega);
                  return (
                    <div key={id} className="bg-background border border-border rounded-xl p-4">
                      <div className="flex items-start justify-between gap-3 mb-3">
                        <div>
                          <p className="text-sm font-semibold text-foreground">{compra.productoNombre || producto?.nombre || `Producto ${compra.productoId}`}</p>
                          <p className="text-xs text-muted-foreground">Cantidad y distribución del inventario</p>
                        </div>
                        <span className="text-xs text-muted-foreground whitespace-nowrap">{compra.productoCodigo || producto?.codigo || "Sin código"}</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        <div className="text-xs text-muted-foreground">
                          Cantidad recibida
                          <div className="mt-1 w-full bg-muted/60 border border-border px-2 py-2 rounded-lg text-sm font-semibold text-foreground">
                            {cantidadTotal}
                          </div>
                        </div>
                        <label className="text-xs text-muted-foreground">A Local
                        <input
                          type="number"
                          min="0"
                          step="0.25"
                          value={datos.cantidadLocal}
                          onChange={(e) =>
                            setLoteDatos((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], cantidadLocal: e.target.value },
                            }))
                          }
                          className="mt-1 w-full bg-card border border-border px-2 py-2 rounded-lg text-sm text-foreground"
                        />
                        </label>
                        <label className="text-xs text-muted-foreground">A Bodega
                        <input
                          type="number"
                          min="0"
                          step="0.25"
                          value={datos.cantidadBodega}
                          onChange={(e) =>
                            setLoteDatos((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], cantidadBodega: e.target.value },
                            }))
                          }
                          className="mt-1 w-full bg-card border border-border px-2 py-2 rounded-lg text-sm text-foreground"
                        />
                        </label>
                      </div>
                      <p className="text-xs mt-2 text-emerald-600 dark:text-emerald-400">
                        Total recibido: {cantidadTotal}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                        <label className="text-xs text-muted-foreground">Precio de compra
                        <input
                          type="text"
                          inputMode="decimal"
                          value={datos.nuevoPrecioCompra}
                          onChange={(e) =>
                            setLoteDatos((prev) => ({
                              ...prev,
                              [id]: {
                                ...prev[id],
                                nuevoPrecioCompra: e.target.value,
                              },
                            }))
                          }
                          onBlur={(e) =>
                            setLoteDatos((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], nuevoPrecioCompra: formatearDineroCampo(e.target.value) },
                            }))
                          }
                          className="mt-1 w-full bg-card border border-border px-2 py-2 rounded-lg text-sm text-right text-foreground"
                        />
                        </label>
                        <label className="text-xs text-muted-foreground">Precio de venta (sin IVA)
                        <input
                          type="text"
                          inputMode="decimal"
                          value={datos.nuevoPrecioVentaSinIva}
                          onChange={(e) =>
                            setLoteDatos((prev) => ({
                              ...prev,
                              [id]: {
                                ...prev[id],
                                nuevoPrecioVentaSinIva: e.target.value,
                              },
                            }))
                          }
                          onBlur={(e) =>
                            setLoteDatos((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], nuevoPrecioVentaSinIva: formatearDineroCampo(e.target.value) },
                            }))
                          }
                          className="mt-1 w-full bg-card border border-border px-2 py-2 rounded-lg text-sm text-right text-foreground"
                        />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-4 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3">
                <span className="text-sm font-medium text-foreground">Total de compra del lote</span>
                <span className="font-display text-lg font-bold text-primary">{formatCurrency(totalCompraLote)}</span>
              </div>

              <div className="flex gap-2">
                <button
                  disabled={procesandoLote || !loteProveedor.trim()}
                  onClick={async () => {
                    const items = seleccionadas.map((id) => ({
                      id,
                      cantidadLocal: parseNumberCO(loteDatos[id]?.cantidadLocal || "0"),
                      cantidadBodega: parseNumberCO(loteDatos[id]?.cantidadBodega || "0"),
                      cantidadRecibida:
                        parseNumberCO(loteDatos[id]?.cantidadLocal || "0") +
                        parseNumberCO(loteDatos[id]?.cantidadBodega || "0"),
                      nuevoPrecioCompra: parseNumberCO(loteDatos[id]?.nuevoPrecioCompra || "0"),
                      nuevoPrecioVentaSinIva: parseNumberCO(loteDatos[id]?.nuevoPrecioVentaSinIva || "0"),
                      tieneIva: false,
                      actualizarPrecioInventario: true,
                    }));
                    if (items.some((item) => item.cantidadRecibida <= 0)) {
                      toast({ title: "Cantidad inválida", description: "Ingresa una cantidad mayor que cero para cada producto.", variant: "destructive" });
                      return;
                    }
                    setProcesandoLote(true);
                    try {
                      const res = await fetch(`${API}/compras/lote-llegada`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json", "X-Operation-Id": crypto.randomUUID() },
                        body: JSON.stringify({
                          proveedor: loteProveedor,
                          fechaLlegada: loteFecha,
                          items,
                        }),
                      });
                      if (!res.ok) {
                        const error = await res.json().catch(() => null);
                        throw new Error(error?.error || `Error del servidor (${res.status})`);
                      }
                      await queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
                      await queryClient.invalidateQueries({ queryKey: ["/api/inventario"] });
                      await queryClient.invalidateQueries({ queryKey: ["/api/historial-precios"] });
                      setLoteOpen(false);
                      setSeleccionadas([]);
                      setLoteProveedor("");
                      toast({ title: "Llegada guardada", description: `Se registraron ${items.length} productos.` });
                    } catch (error) {
                      toast({ title: "No se pudo guardar la llegada", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
                    } finally {
                      setProcesandoLote(false);
                    }
                  }}
                  className="flex-1 px-4 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 disabled:opacity-40 text-sm"
                >
                  {procesandoLote
                    ? "Procesando..."
                    : "Confirmar llegada de todos"}
                </button>
                <button
                  onClick={() => setLoteOpen(false)}
                  className="px-4 py-2.5 bg-muted text-foreground rounded-xl font-medium border border-border text-sm"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {precioConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95">
            <h3 className="text-lg font-display font-bold text-foreground mb-1">
              Precios modificados
            </h3>
            <p className="text-sm text-muted-foreground mb-4">
              Detectamos cambios en los precios. ¿Quieres actualizar el
              inventario con los nuevos precios?
            </p>
            <div className="bg-background border border-border rounded-xl p-4 mb-5 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  P. Compra anterior:
                </span>
                <span className="line-through text-muted-foreground">
                  {formatCurrencyDecimal(precioConfirm.precioCompraAnterior)}
                </span>
              </div>
              <div className="flex justify-between font-medium">
                <span className="text-muted-foreground">P. Compra nuevo:</span>
                <span
                  className={
                    precioConfirm.precioCompraNuevo >
                    precioConfirm.precioCompraAnterior
                      ? "text-destructive"
                      : "text-green-500"
                  }
                >
                  {formatCurrencyDecimal(precioConfirm.precioCompraNuevo)}
                  <span className="text-xs ml-1">
                    (
                    {precioConfirm.precioCompraNuevo >
                    precioConfirm.precioCompraAnterior
                      ? "+"
                      : ""}
                    {(
                      ((precioConfirm.precioCompraNuevo -
                        precioConfirm.precioCompraAnterior) /
                        (precioConfirm.precioCompraAnterior || 1)) *
                      100
                    ).toFixed(1)}
                    %)
                  </span>
                </span>
              </div>
              <div className="border-t border-border pt-2 flex justify-between">
                <span className="text-muted-foreground">
                  P. Venta anterior:
                </span>
                <span className="line-through text-muted-foreground">
                  {formatCurrencyDecimal(precioConfirm.precioVentaAnterior)}
                </span>
              </div>
              <div className="flex justify-between font-medium">
                <span className="text-muted-foreground">
                  P. Venta nuevo (sin IVA):
                </span>
                <span
                  className={
                    precioConfirm.precioVentaNuevo >
                    precioConfirm.precioVentaAnterior
                      ? "text-destructive"
                      : "text-green-500"
                  }
                >
                  {formatCurrencyDecimal(precioConfirm.precioVentaNuevo)}
                </span>
              </div>
            </div>
            <p className="text-xs text-muted-foreground mb-4">
              En ambos casos se guardará el registro de precios en el Historial
              de Precios.
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() =>
                  ejecutarLlegada(
                    precioConfirm.compra,
                    precioConfirm.form,
                    true,
                  )
                }
                disabled={actualizarMutation.isPending}
                className="w-full py-2.5 bg-primary text-primary-foreground rounded-xl font-medium text-sm hover:bg-primary/90"
              >
                ✓ Sí, actualizar inventario con nuevos precios
              </button>
              <button
                onClick={() =>
                  ejecutarLlegada(
                    precioConfirm.compra,
                    precioConfirm.form,
                    false,
                  )
                }
                disabled={actualizarMutation.isPending}
                className="w-full py-2.5 bg-muted text-foreground rounded-xl font-medium text-sm hover:bg-muted/80"
              >
                Solo registrar llegada (mantener precios actuales)
              </button>
              <button
                onClick={() => setPrecioConfirm(null)}
                className="w-full py-2 text-muted-foreground text-sm hover:text-foreground"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6">
        <div className="no-print flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h1 className="text-2xl lg:text-3xl font-display font-bold text-foreground">
              Módulo de Compras
            </h1>
            <p className="text-muted-foreground mt-1 text-sm">
              Pedidos pendientes y registro histórico de llegadas.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <button
                onClick={() => setPrintMenu((p) => !p)}
                className="flex items-center gap-2 px-4 py-2.5 bg-secondary text-secondary-foreground rounded-xl font-medium hover:bg-secondary/80 transition-all border border-border text-sm"
              >
                <Printer className="w-4 h-4" />
                Imprimir
              </button>
              {printMenu && (
                <div className="absolute right-0 top-full mt-1 z-50 bg-card border border-border rounded-xl shadow-2xl overflow-hidden w-52">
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
            {seleccionadas.length > 0 && (
              <button
                onClick={() => {
                  setLoteDatos(
                    Object.fromEntries(
                      seleccionadas.map((id) => [
                        id,
                        (() => {
                          const compra = pendientes.find((item: any) => item.id === id);
                          const producto = productos?.find(
                            (item: any) => item.id === compra?.productoId,
                          );
                          return {
                            cantidadRecibida: "1",
                            cantidadLocal: "1",
                            cantidadBodega: "0",
                            nuevoPrecioCompra: producto
                              ? formatearDineroCampo(String(producto.precioCompra))
                              : "",
                            nuevoPrecioVentaSinIva: producto
                              ? formatearDineroCampo(String(producto.precioVentaSinIva))
                              : "",
                          };
                        })(),
                      ]),
                    ),
                  );
                  setLoteOpen(true);
                }}
                className="flex items-center gap-2 px-4 py-2.5 bg-secondary text-secondary-foreground rounded-xl font-medium hover:bg-secondary/80 transition-all border border-border text-sm"
              >
                Registrar llegada en lote ({seleccionadas.length})
              </button>
            )}
            <button
              onClick={() => {
                setShowAddForm(!showAddForm);
                setProductoSeleccionado(null);
              }}
              className="flex items-center gap-2 px-4 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-all shadow-md text-sm"
            >
              <Plus className="w-4 h-4" />
              Agregar Producto
            </button>
          </div>
        </div>

        {correccionLoteOpen && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[90] flex items-center justify-center p-4">
            <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] overflow-y-auto p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-foreground">Corregir llegada por lote</h3>
                  <p className="text-sm text-muted-foreground">
                    La fecha original se conserva. El proveedor se aplicará a todas las compras seleccionadas.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCorreccionLoteOpen(false)}
                  disabled={guardandoCorreccionLote}
                  aria-label="Cerrar corrección por lote"
                  className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <label className="block text-xs font-medium text-muted-foreground">
                Proveedor (aplica a todos)
                <input
                  value={correccionLoteProveedor}
                  onChange={(event) => setCorreccionLoteProveedor(event.target.value)}
                  disabled={guardandoCorreccionLote}
                  className="mt-1 w-full bg-background border border-border px-3 py-2 rounded-lg text-sm text-foreground"
                />
              </label>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {llegadasSeleccionadas.map((id) => {
                  const compra = llegados.find((item: any) => item.id === id);
                  const datos = correccionLoteDatos[id];
                  if (!compra || !datos) return null;
                  return (
                    <div key={id} className="rounded-xl border border-border bg-background p-3 space-y-3">
                      <div className="flex justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-foreground">{compra.productoNombre}</p>
                          <p className="text-xs text-muted-foreground">
                            Llegada: {compra.fechaLlegada || "—"} · {compra.productoCodigo || "Sin código"}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`Quitar ${compra.productoNombre} de la corrección por lote`}
                          disabled={guardandoCorreccionLote}
                          onClick={() => {
                            setLlegadasSeleccionadas((actuales) => actuales.filter((itemId) => itemId !== id));
                            setCorreccionLoteDatos((actuales) => {
                              const siguiente = { ...actuales };
                              delete siguiente[id];
                              return siguiente;
                            });
                          }}
                          className="text-muted-foreground hover:text-destructive disabled:opacity-50"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Cantidad recibida: {parseNumberCO(datos.cantidadLocal || "0") + parseNumberCO(datos.cantidadBodega || "0")}
                      </p>
                      <div className="grid grid-cols-2 gap-3">
                        {([
                          ["cantidadLocal", "A Local"],
                          ["cantidadBodega", "A Bodega"],
                          ["precioCompra", "Precio de compra"],
                          ["precioVenta", "Precio de venta (sin IVA)"],
                        ] as const).map(([field, label]) => (
                          <label key={field} className="text-xs font-medium text-muted-foreground">
                            {label}
                            <input
                              type="text"
                              inputMode="decimal"
                              value={datos[field]}
                              disabled={guardandoCorreccionLote}
                              onChange={(event) =>
                                setCorreccionLoteDatos((actuales) => ({
                                  ...actuales,
                                  [id]: { ...actuales[id], [field]: event.target.value },
                                }))
                              }
                              className="mt-1 w-full bg-card border border-border px-2 py-2 rounded-lg text-sm text-foreground"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-end gap-2 border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => setCorreccionLoteOpen(false)}
                  disabled={guardandoCorreccionLote}
                  className="px-4 py-2 rounded-lg bg-muted text-foreground text-sm disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void guardarCorreccionLote()}
                  disabled={guardandoCorreccionLote || llegadasSeleccionadas.length === 0}
                  className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
                >
                  {guardandoCorreccionLote ? "Guardando..." : `Guardar ${llegadasSeleccionadas.length} correcciones`}
                </button>
              </div>
            </div>
          </div>
        )}

        {editandoLlegadaId !== null && (
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[90] flex items-center justify-center p-4"
          >
            <div
              className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-6 space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-bold text-foreground">
                Editar compra recibida
              </h3>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Producto correcto
                </label>
                <ProductoAutocomplete
                  key={editandoLlegadaId}
                  productos={productos || []}
                  comprasExistentes={compras || []}
                  selectedId={editProductoId}
                  incluirProductosConCompraPendiente
                  onSelect={(id) => {
                    setEditProductoId(id);
                    const producto = productos?.find((item) => item.id === id);
                    if (producto) {
                      setEditPrecioVenta(String(producto.precioVentaSinIva));
                    }
                  }}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Cantidad recibida en local
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.001"
                  value={editCantidadLocal}
                  onChange={(e) => setEditCantidadLocal(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Cantidad recibida en bodega
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.001"
                  value={editCantidadBodega}
                  onChange={(e) => setEditCantidadBodega(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Total recibido: {editCantidadLocal || editCantidadBodega
                    ? parseNumberCO(editCantidadLocal) + parseNumberCO(editCantidadBodega)
                    : 0}
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Proveedor
                </label>
                <input
                  type="text"
                  value={editProveedor}
                  onChange={(e) => setEditProveedor(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                  placeholder="Nombre del proveedor..."
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Precio de compra correcto
                </label>
                <input
                  type="number"
                  value={editPrecioCompra}
                  onChange={(e) => setEditPrecioCompra(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Precio de venta sin IVA correcto
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={editPrecioVenta}
                  onChange={(e) => setEditPrecioVenta(e.target.value)}
                  className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Si cambia, también se actualizará el precio de venta del producto en inventario.
                </p>
              </div>
              {editProductoId !== null &&
                compraEnEdicion &&
                editProductoId !== compraEnEdicion.productoId && (
                <details
                  open={requiereRestauracionManual ? true : undefined}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"
                >
                  <summary className="cursor-pointer text-xs font-medium text-foreground">
                    Restaurar precios anteriores manualmente (opcional)
                  </summary>
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-muted-foreground">
                      {requiereRestauracionManual
                        ? "Esta llegada no guarda los precios anteriores. Si al recibirla se cambiaron los precios del producto equivocado, ingresa aquí los valores previos para poder restaurarlos. Si no cambiaron, deja estos campos vacíos."
                        : "Si los precios del producto equivocado se modificaron después de esta llegada, puedes indicar aquí los valores anteriores que deben restaurarse."}
                    </p>
                    <label className="block text-xs font-medium text-muted-foreground">
                      Precio de compra anterior
                    </label>
                    <input
                      type="number"
                      value={editPrecioCompraAnterior}
                      onChange={(e) => setEditPrecioCompraAnterior(e.target.value)}
                      className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                    />
                    <label className="block text-xs font-medium text-muted-foreground">
                      Precio de venta sin IVA anterior
                    </label>
                    <input
                      type="number"
                      value={editPrecioVentaSinIvaAnterior}
                      onChange={(e) => setEditPrecioVentaSinIvaAnterior(e.target.value)}
                      className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                    />
                    <label className="block text-xs font-medium text-muted-foreground">
                      Precio de venta con IVA anterior
                    </label>
                    <input
                      type="number"
                      value={editPrecioVentaConIvaAnterior}
                      onChange={(e) => setEditPrecioVentaConIvaAnterior(e.target.value)}
                      className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm"
                    />
                    <label className="flex items-center gap-2 text-xs text-foreground">
                      <input
                        type="checkbox"
                        checked={editTieneIvaAnterior}
                        onChange={(e) => setEditTieneIvaAnterior(e.target.checked)}
                      />
                      El precio anterior tenía IVA
                    </label>
                  </div>
                </details>
              )}
              <div className="flex gap-2 pt-2">
                <button
                  onClick={async () => {
                    if (
                      guardandoCorreccion ||
                      editandoLlegadaId === null ||
                      editProductoId === null
                    ) return;
                    setGuardandoCorreccion(true);
                    try {
                      const payload: Record<string, unknown> = {
                        cantidadRecibida:
                          parseNumberCO(editCantidadLocal) +
                          parseNumberCO(editCantidadBodega),
                        cantidadLocal: parseNumberCO(editCantidadLocal),
                        cantidadBodega: parseNumberCO(editCantidadBodega),
                        proveedor: editProveedor,
                        precioCompraRegistrado: editPrecioCompra,
                        precioVentaRegistrado: editPrecioVenta,
                        productoId: editProductoId,
                      };
                      const preciosManuales = [
                        editPrecioCompraAnterior,
                        editPrecioVentaSinIvaAnterior,
                        editPrecioVentaConIvaAnterior,
                      ];
                      if (
                        editProductoId !== compraEnEdicion?.productoId &&
                        preciosManuales.every((value) => value.trim() !== "") &&
                        productoOriginal
                      ) {
                        payload.preciosInventarioAntesManual = {
                          precioCompra: parseNumberCO(editPrecioCompraAnterior),
                          precioVentaSinIva: parseNumberCO(editPrecioVentaSinIvaAnterior),
                          precioVentaConIva: parseNumberCO(editPrecioVentaConIvaAnterior),
                          tieneIva: editTieneIvaAnterior,
                        };
                        payload.preciosInventarioActualesEsperados = {
                          precioCompra: productoOriginal.precioCompra,
                          precioVentaSinIva: productoOriginal.precioVentaSinIva,
                          precioVentaConIva: productoOriginal.precioVentaConIva,
                          tieneIva: productoOriginal.tieneIva,
                        };
                      }
                      await leerRespuestaApi(fetch(
                        `${API}/compras/${editandoLlegadaId}/corregir`,
                        {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(payload),
                        },
                      ));
                      await queryClient.invalidateQueries({
                        queryKey: ["/api/compras"],
                      });
                      await queryClient.invalidateQueries({
                        queryKey: ["/api/inventario"],
                      });
                      setEditandoLlegadaId(null);
                      setEditProductoId(null);
                    } catch (error) {
                      if (esOperacionEncoladaOffline(error)) {
                        await queryClient.invalidateQueries({
                          queryKey: ["/api/compras"],
                        });
                        await queryClient.invalidateQueries({
                          queryKey: ["/api/inventario"],
                        });
                        setEditandoLlegadaId(null);
                        setEditProductoId(null);
                        return;
                      }
                      if (esOperacionOfflineNoGuardada(error)) return;
                      toast({
                        title: "No se pudo guardar la corrección",
                        description: error instanceof Error ? error.message : String(error),
                        variant: "destructive",
                      });
                    } finally {
                      setGuardandoCorreccion(false);
                    }
                  }}
                  disabled={guardandoCorreccion || editProductoId === null}
                  className="flex-1 px-4 py-2 bg-primary text-primary-foreground rounded-xl font-medium text-sm"
                >
                  {guardandoCorreccion ? "Guardando..." : "Guardar corrección"}
                </button>
                <button
                  onClick={() => {
                    setEditandoLlegadaId(null);
                    setEditProductoId(null);
                  }}
                  disabled={guardandoCorreccion}
                  className="px-4 py-2 bg-muted text-foreground rounded-xl font-medium border border-border text-sm"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        )}
        {/* Autocomplete add form */}
        {showAddForm && (
          <div className="no-print bg-card border border-border rounded-2xl p-5 animate-in fade-in slide-in-from-top-3 shadow-xl">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-foreground">
                Agregar producto a lista de compras
              </h3>
              <button
                onClick={() => setShowAddForm(false)}
                className="p-1 hover:bg-muted rounded-lg"
              >
                <X className="w-4 h-4 text-muted-foreground" />
              </button>
            </div>
            <div className="flex gap-3 flex-col sm:flex-row items-end">
              <ProductoAutocomplete
                productos={productos || []}
                comprasExistentes={compras || []}
                onSelect={(id) => setProductoSeleccionado(id)}
                onCreateNew={abrirCrearProducto}
              />
              <button
                onClick={handleAddManual}
                disabled={crearMutation.isPending || !productoSeleccionado}
                className="px-5 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-all disabled:opacity-50 text-sm whitespace-nowrap"
              >
                {crearMutation.isPending ? "Agregando..." : "Agregar"}
              </button>
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="text-center py-8 text-muted-foreground">
            Cargando...
          </div>
        ) : pendientes.length === 0 && llegados.length === 0 ? (
          <div className="text-center py-12 bg-card rounded-2xl border border-border">
            <PackageCheck className="w-12 h-12 text-muted-foreground mx-auto mb-4 opacity-50" />
            <h3 className="text-lg font-medium text-foreground">
              No hay compras registradas
            </h3>
            <p className="text-muted-foreground text-sm">
              Agrega un producto para iniciar un pedido.
            </p>
          </div>
        ) : (
          <div className="space-y-8">
            {pendientes.length > 0 && (
              <div className="no-print">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                  <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-destructive inline-block"></span>
                    Pedidos Pendientes ({pendientes.length})
                  </h3>
                  <div className="relative w-full sm:max-w-sm">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input
                      type="search"
                      value={buscarPendientes}
                      onChange={(e) => setBuscarPendientes(e.target.value)}
                      placeholder="Buscar pendiente por nombre..."
                      aria-label="Buscar productos pendientes por nombre"
                      className="w-full bg-background border border-border pl-9 pr-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                    />
                  </div>
                </div>
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  {([
                    ["todos", "Todos"],
                    ["tipo", "Por tipo"],
                    ["filtros", "Por existencias"],
                  ] as const).map(([modo, etiqueta]) => (
                    <button
                      key={modo}
                      type="button"
                      onClick={() => setModoPendientes(modo)}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                        modoPendientes === modo
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {modo === "filtros" ? <SlidersHorizontal className="mr-1 inline h-3.5 w-3.5" /> : null}
                      {etiqueta}
                    </button>
                  ))}
                </div>
                {buscarPendientes.trim() && (
                  <p className="text-xs text-muted-foreground mb-3">
                    Mostrando {pendientesFiltrados.length} de {pendientes.length} pedidos pendientes.
                  </p>
                )}
                <div className="space-y-5">
                  {pendientesFiltrados.length === 0 ? (
                    <div className="bg-card border border-border rounded-xl px-4 py-8 text-center text-sm text-muted-foreground">
                      No hay productos pendientes que coincidan con la búsqueda.
                    </div>
                  ) : gruposPendientes.filter((grupo) => grupo.compras.length > 0).map((grupo) => {
                    const comprasGrupo = grupo.compras;
                    const idsGrupo = comprasGrupo.map((compra) => compra.id);
                    const grupoSeleccionadoCompleto =
                      idsGrupo.length > 0 &&
                      idsGrupo.every((id) => seleccionadas.includes(id));
                    return (
                      <section
                        key={grupo.key}
                        className="space-y-3"
                      >
                        <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/30 p-3 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <h4 className="font-semibold text-foreground">{grupo.titulo}</h4>
                            <p className="text-xs text-muted-foreground">{comprasGrupo.length} pedido(s)</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => alternarSeleccionGrupo(idsGrupo)}
                              disabled={idsGrupo.length === 0}
                              aria-label={grupoSeleccionadoCompleto ? `Quitar selección de ${grupo.titulo}` : `Seleccionar todos en ${grupo.titulo}`}
                              className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50 dark:text-emerald-300"
                            >
                              {grupoSeleccionadoCompleto
                                ? "Quitar selección"
                                : "Seleccionar todos"}
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2 2xl:grid-cols-3">
                            {comprasGrupo.map((compra) => {
                              const seleccionada = seleccionadas.includes(compra.id);
                              return (
                    <div
                      key={compra.id}
                      className={`overflow-hidden rounded-xl border shadow-md transition-colors ${
                        seleccionada
                          ? "border-emerald-500/60 bg-emerald-50/20 dark:bg-emerald-950/10"
                          : "border-destructive/40 bg-card"
                      }`}
                    >
                      <div className="flex">
                        <button
                          type="button"
                          aria-pressed={seleccionada}
                          aria-label={`${seleccionada ? "Quitar selección de" : "Seleccionar"} ${compra.productoNombre} para registrar llegada en lote`}
                          title="Seleccionar para llegada en lote"
                          onClick={() => setSeleccionadas((actuales) =>
                            actuales.includes(compra.id)
                              ? actuales.filter((id) => id !== compra.id)
                              : [...actuales, compra.id],
                          )}
                          className={`group flex w-12 shrink-0 touch-manipulation items-center justify-center self-stretch border-r transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500 ${
                            seleccionada
                              ? "border-emerald-500/30 bg-emerald-500/5"
                              : "border-border/50 bg-transparent hover:bg-emerald-500/5"
                          }`}
                        >
                          <span
                            className={`flex h-5 w-5 items-center justify-center rounded-full border transition-colors ${
                              seleccionada
                                ? "border-emerald-600 bg-emerald-600 text-white"
                                : "border-muted-foreground/40 bg-card text-transparent group-hover:border-emerald-500"
                            }`}
                          >
                            {seleccionada && <Check className="h-3 w-3" />}
                          </span>
                        </button>
                        <div className="flex min-w-0 flex-1 flex-col gap-2 p-2 xl:flex-row xl:items-center xl:gap-3">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-destructive/10">
                              <Truck className="h-4 w-4 text-destructive" />
                            </div>
                            <div className="min-w-0">
                              <h3 className="truncate text-sm font-bold text-foreground">
                                {compra.productoNombre}
                              </h3>
                              <p className="line-clamp-2 break-words text-xs leading-4 text-muted-foreground">
                                Cód: {compra.productoCodigo}
                                {compra.productoMarca
                                  ? ` | ${compra.productoMarca}`
                                  : ""}{" "}
                                | Stock mín: {compra.stockMinimo}
                              </p>
                            </div>
                          </div>
                          <div className="flex w-full flex-shrink-0 items-center justify-between gap-2 xl:w-auto">
                            <div className="px-1 text-center">
                              <p className="text-xs text-muted-foreground">
                                Stock actual
                              </p>
                              <p
                                className={`text-lg font-bold leading-5 ${compra.stockActual <= 0 ? "text-destructive" : "text-foreground"}`}
                              >
                                {compra.stockActual}
                              </p>
                            </div>
                            {(compra as any)._pendiente ? (
                              <span
                                className="text-xs text-amber-400 font-medium whitespace-nowrap px-3"
                                title="Guardado local, esperando sincronizar"
                              >
                                ⏳ Sincronizando...
                              </span>
                            ) : (
                              <div className="flex flex-shrink-0 gap-2">
                                <button
                                  onClick={() => openLlegada(compra)}
                                  className="whitespace-nowrap rounded-xl bg-primary px-3 py-2 text-xs font-medium text-primary-foreground transition-all hover:bg-primary/90"
                                >
                                  Ingresar Inventario
                                </button>
                                <button
                                  onClick={() => handleEliminar(compra.id)}
                                  className="p-2 text-muted-foreground hover:text-destructive bg-muted rounded-xl transition-colors"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {llegadaOpen === compra.id && (
                        <div className="border-t border-border p-4 bg-background animate-in fade-in slide-in-from-top-2">
                          <h4 className="text-sm font-bold text-foreground mb-3">
                            Registrar llegada de mercancía
                          </h4>
                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
                            <div className="col-span-2 sm:col-span-2 lg:col-span-2">
                              <label className="block text-xs text-muted-foreground mb-1">
                                Cantidad recibida
                              </label>
                              <div className="w-full bg-muted/60 border border-border px-3 py-2 rounded-lg text-sm font-semibold text-foreground">
                                {parseNumberCO(llegadaForm.cantidadLocal) +
                                  parseNumberCO(llegadaForm.cantidadBodega)}
                              </div>
                              <div className="grid grid-cols-2 gap-2 mt-2">
                                <div>
                                  <label className="block text-[11px] text-muted-foreground mb-1">
                                    🏪 A Local
                                  </label>
                                  <input
                                    type="number"
                                    value={llegadaForm.cantidadLocal}
                                    onChange={(e) =>
                                      setLlegadaForm({
                                        ...llegadaForm,
                                        cantidadLocal: e.target.value,
                                      })
                                    }
                                    className="w-full min-w-0 appearance-none bg-card border border-border px-2 py-1.5 rounded-lg text-xs focus:ring-1 focus:ring-primary outline-none"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[11px] text-muted-foreground mb-1">
                                    📦 A Bodega
                                  </label>
                                  <input
                                    type="number"
                                    value={llegadaForm.cantidadBodega}
                                    onChange={(e) =>
                                      setLlegadaForm({
                                        ...llegadaForm,
                                        cantidadBodega: e.target.value,
                                      })
                                    }
                                    className="w-full min-w-0 appearance-none bg-card border border-border px-2 py-1.5 rounded-lg text-xs focus:ring-1 focus:ring-primary outline-none"
                                  />
                                </div>
                              </div>
                              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-1">
                                Total recibido: {parseNumberCO(llegadaForm.cantidadLocal) + parseNumberCO(llegadaForm.cantidadBodega)}
                              </p>
                            </div>
                            <div>
                              <label className="block text-xs text-muted-foreground mb-1">
                                P. Compra nuevo
                              </label>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={llegadaForm.nuevoPrecioCompra}
                                onChange={(e) =>
                                  setLlegadaForm({
                                    ...llegadaForm,
                                    nuevoPrecioCompra: e.target.value,
                                  })
                                }
                                onBlur={(e) =>
                                  setLlegadaForm({
                                    ...llegadaForm,
                                    nuevoPrecioCompra: formatearDineroCampo(e.target.value),
                                  })
                                }
                                className="w-full bg-card border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                              />
                              {productos?.find(
                                (p) => p.id === compra.productoId,
                              ) && (
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  Actual:{" "}
                                  {formatCurrency(
                                    productos.find(
                                      (p) => p.id === compra.productoId,
                                    )!.precioCompra,
                                  )}
                                </p>
                              )}
                            </div>
                            <div>
                              <label className="block text-xs text-muted-foreground mb-1">
                                P. Venta s/IVA nuevo
                              </label>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={llegadaForm.nuevoPrecioVentaSinIva}
                                onChange={(e) =>
                                  setLlegadaForm({
                                    ...llegadaForm,
                                    nuevoPrecioVentaSinIva: e.target.value,
                                  })
                                }
                                onBlur={(e) =>
                                  setLlegadaForm({
                                    ...llegadaForm,
                                    nuevoPrecioVentaSinIva: formatearDineroCampo(e.target.value),
                                  })
                                }
                                className="w-full bg-card border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                              />
                              {productos?.find(
                                (p) => p.id === compra.productoId,
                              ) && (
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  c/IVA:{" "}
                                  {formatCurrency(
                                    productos.find(
                                      (p) => p.id === compra.productoId,
                                    )!.precioVentaConIva,
                                  )}
                                </p>
                              )}
                            </div>
                            <div>
                              <label className="block text-xs text-muted-foreground mb-1">
                                IVA
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  setLlegadaForm({
                                    ...llegadaForm,
                                    tieneIva: !llegadaForm.tieneIva,
                                  })
                                }
                                className={`w-full py-2 rounded-lg border text-xs font-medium transition-all ${llegadaForm.tieneIva ? "bg-primary/20 border-primary text-primary" : "bg-card border-border text-muted-foreground"}`}
                              >
                                {llegadaForm.tieneIva ? "✓ Con IVA" : "Sin IVA"}
                              </button>
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-xs text-muted-foreground mb-1">
                                Proveedor
                              </label>
                              <input
                                type="text"
                                placeholder="Nombre del proveedor..."
                                value={llegadaForm.proveedor}
                                onChange={(e) =>
                                  setLlegadaForm({
                                    ...llegadaForm,
                                    proveedor: e.target.value,
                                  })
                                }
                                className="w-full bg-card border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                              />
                              <div>
                                <label className="block text-xs font-medium text-muted-foreground mb-1">
                                  Fecha de llegada
                                </label>
                                <input
                                  type="date"
                                  value={llegadaForm.fechaLlegada}
                                  onChange={(e) =>
                                    setLlegadaForm({
                                      ...llegadaForm,
                                      fechaLlegada: e.target.value,
                                    })
                                  }
                                  className="w-full bg-card border border-border px-3 py-2 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                                />
                              </div>
                            </div>
                          </div>
                          <div className="flex gap-3 mt-4 justify-end">
                            <button
                              onClick={() => setLlegadaOpen(null)}
                              className="px-4 py-2 bg-muted text-foreground rounded-lg text-sm font-medium hover:bg-muted/80 transition-colors"
                            >
                              Cancelar
                            </button>
                            <button
                              onClick={() => handleLlegada(compra)}
                              disabled={actualizarMutation.isPending}
                              className="px-5 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-500 transition-colors"
                            >
                              {actualizarMutation.isPending
                                ? "Guardando..."
                                : "Confirmar Llegada"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                              );
                            })}
                          </div>
                      </section>
                    );
                  })}
                </div>
              </div>
            )}

            {llegados.length > 0 && (
              <div className="print-zone">
                <h3 className="no-print text-sm font-medium text-muted-foreground uppercase tracking-wider mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-green-500 inline-block"></span>
                  Historial de Llegadas ({llegados.length})
                </h3>
                <div className="print-only print-date-header">
                  <strong>Historial de Llegadas — Compras</strong>
                  <span style={{ float: "right" }}>
                    {new Date().toLocaleDateString("es-CO", {
                      year: "numeric",
                      month: "long",
                      day: "numeric",
                    })}
                  </span>
                </div>
                <div className="no-print relative max-w-sm mb-3">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder="Buscar producto, marca o proveedor..."
                    value={buscarHistorial}
                    onChange={(e) => setBuscarHistorial(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 bg-background border border-border rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                  />
                </div>
                <div className="no-print flex items-center gap-2 mb-3">
                  <label className="text-xs font-medium text-muted-foreground">
                    Mes a imprimir:
                  </label>
                  <select
                    value={mesImprimir}
                    onChange={(e) => setMesImprimir(e.target.value)}
                    className="bg-background border border-border px-3 py-1.5 rounded-lg text-sm focus:ring-1 focus:ring-primary outline-none"
                  >
                    {[
                      ...new Set(
                        llegados
                          .filter((c: any) => c.fechaLlegada)
                          .map((c: any) => c.fechaLlegada.slice(0, 7)),
                      ),
                    ]
                      .sort()
                      .reverse()
                      .map((clave) => (
                        <option key={clave} value={clave}>
                          {NOMBRES_MES[parseInt(clave.split("-")[1])]}{" "}
                          {clave.split("-")[0]}
                        </option>
                      ))}
                  </select>
                </div>
                {llegadasSeleccionadas.length > 0 && (
                  <div className="no-print mb-3">
                    <button
                      type="button"
                      onClick={abrirCorreccionLote}
                      className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-medium text-primary hover:bg-primary/15"
                    >
                      Corregir llegada seleccionada ({llegadasSeleccionadas.length})
                    </button>
                  </div>
                )}
                {agruparPorAnioMes(llegadosFiltrados).map(({ anio, meses }) => {
                  const totalAnio = meses.reduce(
                    (s, [, items]) =>
                      s +
                      items.reduce(
                        (s2, c) =>
                          s2 +
                          (c.cantidadRecibida ?? 0) *
                            (c.precioCompraRegistrado ?? 0),
                        0,
                      ),
                    0,
                  );
                  const anioAbierto = aniosAbiertos.has(anio);

                  return (
                    <div key={anio} className="mb-3">
                      <button
                        onClick={() =>
                          setAniosAbiertos((prev) => {
                            const s = new Set(prev);
                            s.has(anio) ? s.delete(anio) : s.add(anio);
                            return s;
                          })
                        }
                        className="no-print w-full flex items-center justify-between bg-muted px-4 py-2.5 rounded-xl border border-border"
                      >
                        <span className="font-bold text-foreground flex items-center gap-2">
                          {anioAbierto ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}{" "}
                          {anio}
                        </span>
                        <span className="text-sm font-bold text-primary">
                          Total invertido en el año: {formatCurrency(totalAnio)}
                        </span>
                      </button>

                      {(anioAbierto || true) && (
                        <div
                          className={`pl-3 mt-2 space-y-2 ${anioAbierto ? "" : "hidden"} ${mesImprimir.startsWith(anio + "-") ? "print:block" : "print:hidden"}`}
                        >
                          {meses.map(([mes, items]) => {
                            const claveMes = `${anio}-${mes}`;
                            const mesAbierto = mesesAbiertos.has(claveMes);
                            const totalesMes = items.reduce(
                              (totales, c) => {
                                const cantidad = c.cantidadRecibida ?? 0;
                                const precioCompra = c.precioCompraRegistrado ?? 0;
                                const precioVenta = c.precioVentaRegistrado ?? 0;
                                totales.compra += cantidad * precioCompra;
                                totales.venta += cantidad * precioVenta;
                                totales.ganancia += cantidad * (precioVenta - precioCompra);
                                return totales;
                              },
                              { compra: 0, venta: 0, ganancia: 0 },
                            );

                            return (
                              <div
                                key={claveMes}
                                className={`${anioAbierto ? "" : "hidden"} ${claveMes === mesImprimir ? "print:block" : "print:hidden"}`}
                              >
                                <button
                                  onClick={() =>
                                    setMesesAbiertos((prev) => {
                                      const s = new Set(prev);
                                      s.has(claveMes)
                                        ? s.delete(claveMes)
                                        : s.add(claveMes);
                                      return s;
                                    })
                                  }
                                  className="no-print w-full flex items-center justify-between bg-background px-4 py-2 rounded-lg border border-border"
                                >
                                  <span className="font-medium text-foreground text-sm flex items-center gap-2">
                                    {mesAbierto ? (
                                      <ChevronUp className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    )}{" "}
                                    {NOMBRES_MES[parseInt(mes)]}
                                  </span>
                                  <span className="text-sm font-bold text-foreground">
                                    {formatCurrency(totalesMes.compra)}
                                  </span>
                                </button>

                                <div className="print-only print-date-header">
                                  <strong>
                                    {NOMBRES_MES[parseInt(mes)]} {anio}
                                  </strong>
                                </div>

                                <div
                                  className={`overflow-x-auto mt-2 bg-card border border-border rounded-2xl ${mesAbierto ? "" : "hidden"} ${claveMes === mesImprimir ? "print:block" : "print:hidden"}`}
                                >
                                  <table className="compras-print-table mobile-card-table w-full text-sm text-left">
                                    <thead>
                                      <tr className="bg-muted text-muted-foreground border-b border-border">
                                        <th className="px-4 py-3 font-medium whitespace-nowrap">
                                          Fecha
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap">
                                          Producto
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap hidden sm:table-cell print:table-cell">
                                          Marca
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap">
                                          Cant.
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap hidden md:table-cell print:table-cell">
                                          P. Compra
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap hidden md:table-cell print:table-cell">
                                          P. Venta
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap">
                                          Total Compra
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap">
                                          Total Venta
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap">
                                          Total Ganancia
                                        </th>
                                        <th className="px-4 py-3 font-medium whitespace-nowrap hidden lg:table-cell print:table-cell">
                                          Proveedor
                                        </th>
                                        <th className="px-4 py-3 font-medium no-print"></th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border">
                                      {items.map((compra) => {
                                        const cantRec =
                                          compra.cantidadRecibida ?? 0;
                                        const precioC =
                                          compra.precioCompraRegistrado ?? 0;
                                        const precioV =
                                          compra.precioVentaRegistrado ?? 0;
                                        const totalCompra = cantRec * precioC;
                                        const totalVenta = cantRec * precioV;
                                        const totalGanancia = totalVenta - totalCompra;
                                        return (
                                          <tr
                                            key={compra.id}
                                            className="hover:bg-muted/30 transition-colors"
                                          >
                                            <td className="px-4 py-3 text-muted-foreground whitespace-nowrap text-xs">
                                              {compra.fechaLlegada
                                                ? new Date(
                                                    compra.fechaLlegada +
                                                      "T12:00:00",
                                                  ).toLocaleDateString("es-CO")
                                                : "—"}
                                            </td>
                                            <td className="px-4 py-3 font-medium text-foreground">
                                              {compra.productoNombre}
                                            </td>
                                            <td className="px-4 py-3 text-muted-foreground hidden sm:table-cell print:table-cell">
                                              {compra.productoMarca || "—"}
                                            </td>
                                            <td className="px-4 py-3 font-medium">
                                              {cantRec > 0 ? cantRec : "—"}
                                            </td>
                                            <td className="px-4 py-3 text-muted-foreground hidden md:table-cell print:table-cell">
                                              {precioC > 0
                                                ? formatCurrency(precioC)
                                                : "—"}
                                            </td>
                                            <td className="px-4 py-3 text-muted-foreground hidden md:table-cell print:table-cell">
                                              {precioV > 0
                                                ? formatCurrency(precioV)
                                                : "—"}
                                            </td>
                                            <td className="px-4 py-3 font-bold text-primary">
                                              {totalCompra > 0
                                                ? formatCurrency(totalCompra)
                                                : "—"}
                                            </td>
                                            <td className="px-4 py-3 font-bold text-primary">
                                              {totalVenta > 0
                                                ? formatCurrency(totalVenta)
                                                : "—"}
                                            </td>
                                            <td className="px-4 py-3 font-bold text-emerald-600 dark:text-emerald-400">
                                              {totalGanancia !== 0
                                                ? formatCurrency(totalGanancia)
                                                : "—"}
                                            </td>
                                            <td className="px-4 py-3 text-muted-foreground hidden lg:table-cell print:table-cell">
                                              {compra.proveedor || "—"}
                                            </td>
                                            <td className="px-4 py-3 no-print">
                                              <div className="flex gap-1 justify-end">
                                                <input
                                                  type="checkbox"
                                                  checked={llegadasSeleccionadas.includes(compra.id)}
                                                  onChange={(event) =>
                                                    setLlegadasSeleccionadas((actuales) =>
                                                      event.target.checked
                                                        ? [...actuales, compra.id]
                                                        : actuales.filter((id) => id !== compra.id),
                                                    )
                                                  }
                                                  aria-label={`Seleccionar ${compra.productoNombre} para corregir llegada por lote`}
                                                  className="mx-1 accent-primary"
                                                />
                                                <button
                                                  onClick={() => {
                                                    setEditandoLlegadaId(
                                                      compra.id,
                                                    );
                                                    setEditProductoId(
                                                      compra.productoId,
                                                    );
                                                    setEditCantidadLocal(
                                                      String(
                                                        compra.cantidadLocalRecibida ??
                                                          cantRec,
                                                      ),
                                                    );
                                                    setEditCantidadBodega(
                                                      String(
                                                        compra.cantidadBodegaRecibida ??
                                                          0,
                                                      ),
                                                    );
                                                    setEditProveedor(
                                                      compra.proveedor || "",
                                                    );
                                                    setEditPrecioCompra(
                                                      String(precioC),
                                                    );
                                                    setEditPrecioVenta(
                                                      String(
                                                        compra.precioVentaRegistrado ??
                                                          productos?.find(
                                                            (producto) =>
                                                              producto.id === compra.productoId,
                                                          )?.precioVentaSinIva ??
                                                          0,
                                                      ),
                                                    );
                                                    setEditPrecioCompraAnterior("");
                                                    setEditPrecioVentaSinIvaAnterior("");
                                                    setEditPrecioVentaConIvaAnterior("");
                                                    setEditTieneIvaAnterior(false);
                                                  }}
                                                  className="p-1 text-muted-foreground hover:text-primary rounded transition-colors"
                                                >
                                                  <Pencil className="w-4 h-4" />
                                                </button>
                                                <button
                                                  onClick={() =>
                                                    handleEliminar(compra.id)
                                                  }
                                                  className="p-1 text-muted-foreground hover:text-destructive rounded transition-colors"
                                                >
                                                  <X className="w-4 h-4" />
                                                </button>
                                              </div>
                                            </td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                    <tfoot className="border-t-2 border-border bg-muted/30">
                                      <tr>
                                        <td colSpan={6} className="px-4 py-3 text-right font-bold text-foreground uppercase text-xs tracking-wider hidden md:table-cell print:table-cell">
                                          Total del mes
                                        </td>
                                        <td colSpan={3} className="px-4 py-3 text-right font-bold text-foreground uppercase text-xs tracking-wider md:hidden print:hidden">
                                          Total del mes
                                        </td>
                                        <td className="px-4 py-3 font-display font-bold text-lg text-primary whitespace-nowrap">
                                          {formatCurrency(totalesMes.compra)}
                                        </td>
                                        <td className="px-4 py-3 font-display font-bold text-lg text-primary whitespace-nowrap">
                                          {formatCurrency(totalesMes.venta)}
                                        </td>
                                        <td className="px-4 py-3 font-display font-bold text-lg text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                                          {formatCurrency(totalesMes.ganancia)}
                                        </td>
                                        <td className="hidden lg:table-cell print:table-cell"></td>
                                        <td className="no-print"></td>
                                      </tr>
                                    </tfoot>
                                  </table>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
      {productoNuevoAbierto && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onMouseDown={() => setProductoNuevoAbierto(false)}>
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-card shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-border p-4">
              <div>
                <h2 className="font-bold">{productoNuevoId === null ? "Crear producto y agregar a Compras" : "Agregar producto a Compras"}</h2>
                <p className="mt-1 text-xs text-muted-foreground">El producto se crea con stock inicial en cero.</p>
              </div>
              <button type="button" onClick={() => setProductoNuevoAbierto(false)} aria-label="Cerrar" className="rounded-lg p-2 text-muted-foreground hover:bg-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {([
                  ["nombre", "Nombre", true],
                  ["codigo", "Código", true],
                  ["tipo", "Tipo", false],
                  ["marca", "Marca", false],
                  ["referencia", "Referencia", false],
                  ["precioCompra", "Precio de compra", false],
                  ["precioVentaSinIva", "Precio de venta sin IVA", false],
                ] as const).map(([campo, etiqueta, requerido]) => (
                  <label key={campo} className={`block text-sm font-medium ${campo === "nombre" || campo === "codigo" ? "sm:col-span-2" : ""}`}>
                    {etiqueta}
                    <input
                      type={campo === "precioCompra" || campo === "precioVentaSinIva" ? "text" : "text"}
                      inputMode={campo === "precioCompra" || campo === "precioVentaSinIva" ? "decimal" : undefined}
                      required={requerido}
                      disabled={productoNuevoId !== null}
                      value={productoNuevo[campo]}
                      onChange={(e) => setProductoNuevo((actual) => ({ ...actual, [campo]: e.target.value }))}
                      className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 disabled:opacity-60"
                    />
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Los precios pueden completarse después; el pedido pendiente se crea inmediatamente.</p>
              {!navigator.onLine && <p className="text-sm text-amber-600">Necesitas conexión para crear el producto y su pedido.</p>}
              {errorProductoNuevo && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{errorProductoNuevo}</p>}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" onClick={() => setProductoNuevoAbierto(false)} className="rounded-lg border border-border px-4 py-2 text-sm">Cancelar</button>
                <button
                  type="button"
                  onClick={() => void crearProductoYAgregarCompra()}
                  disabled={!productoNuevo.nombre.trim() || !productoNuevo.codigo.trim() || crearProductoMutation.isPending || crearMutation.isPending || !navigator.onLine}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
                >
                  {crearProductoMutation.isPending || crearMutation.isPending ? "Guardando..." : productoNuevoId === null ? "Crear y agregar" : "Reintentar agregar pedido"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <ConfirmDeleteDialog
        open={deleteCompraId !== null}
        description="La orden de compra se eliminará de forma permanente. Si ya fue recibida, se revertirá el stock disponible; si no alcanza, el borrado se cancelará y se explicará el motivo. Los precios se restauran automáticamente solo cuando existe una copia segura."
        onCancel={() => {
          if (eliminarMutation.isPending) return;
          setDeleteCompraId(null);
        }}
        onConfirm={() => {
          if (deleteCompraId === null) return;
          eliminarMutation.mutate({ id: deleteCompraId }, {
            onSuccess: (respuesta) => {
              queryClient.invalidateQueries({ queryKey: ["/api/compras"] });
              queryClient.invalidateQueries({ queryKey: ["/api/inventario"] });
              setDeleteCompraId(null);
              toast({
                title: "Compra eliminada",
                description: respuesta.mensaje,
              });
            },
            onError: (error) => {
              toast({
                title: "No se pudo eliminar la compra",
                description:
                  error instanceof Error ? error.message : String(error),
                variant: "destructive",
              });
            },
          });
        }}
        confirming={eliminarMutation.isPending}
      />
    </Layout>
  );
}
