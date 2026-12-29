export interface RegistroBusquedaGlobal {
  id: string;
  categoria: string;
  titulo: string;
  detalle: string;
  ruta: string;
  textoBusqueda: string;
  fechaOrden?: string;
  esRegistroProducto?: boolean;
}

export interface DatosBusquedaGlobal {
  creditos: unknown[];
  clientes: unknown[];
  trabajadores: unknown[];
  ventas?: unknown[];
  compras?: unknown[];
}

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function texto(valor: unknown): string {
  return typeof valor === "string" || typeof valor === "number"
    ? String(valor).trim()
    : "";
}

function normalizar(valor: string): string {
  return valor.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();
}

function numero(valor: unknown): string {
  const parsed = Number(valor);
  return Number.isFinite(parsed)
    ? parsed.toLocaleString("es-CO", { maximumFractionDigits: 3 })
    : "";
}

function registroProducto(
  id: string,
  categoria: string,
  titulo: string,
  fecha: string,
  cantidad: unknown,
  precio: unknown,
  referencia: string,
  ruta: string,
  nombre: string,
  codigo: string,
): RegistroBusquedaGlobal {
  return {
    id,
    categoria,
    titulo,
    detalle: [
      fecha,
      `Cantidad: ${numero(cantidad) || "—"}`,
      precio === undefined || precio === null ? "" : `Valor: $${numero(precio)}`,
      referencia,
    ].filter(Boolean).join(" · "),
    ruta,
    textoBusqueda: [nombre, codigo].filter(Boolean).join(" "),
    fechaOrden: fecha,
    esRegistroProducto: true,
  };
}

export function crearRegistrosBusquedaGlobal(
  datos: DatosBusquedaGlobal,
): RegistroBusquedaGlobal[] {
  const creditos = datos.creditos.flatMap((valor) => {
    if (!esObjeto(valor)) return [];
    const nombre = texto(valor.nombreCliente);
    const concepto = texto(valor.concepto);
    const placa = texto(valor.placaVehiculo);
    const telefono = texto(valor.telefonoCliente);
    const saldo = Number(valor.valorRestante) ||
      Math.max(0, (Number(valor.valorCredito) || 0) - (Number(valor.valorAbonado) || 0));
    const id = texto(valor.id);
    return [{
      id: `credito-${id}`,
      categoria: "Crédito",
      titulo: `${concepto || "Crédito"} · ${nombre || "Cliente sin nombre"}`,
      detalle: [placa, telefono, `Saldo: $${saldo.toLocaleString("es-CO")}`].filter(Boolean).join(" · "),
      ruta: "/creditos",
      textoBusqueda: [nombre, concepto, placa, telefono].join(" "),
    }];
  });

  const clientes = datos.clientes.flatMap((valor) => {
    if (!esObjeto(valor)) return [];
    const nombre = texto(valor.nombre);
    const telefono = [texto(valor.telefono), texto(valor.telefono2)].filter(Boolean).join(" · ");
    const vehiculos = Array.isArray(valor.vehiculos) ? valor.vehiculos : [];
    const placas = vehiculos.flatMap((vehiculo) =>
      esObjeto(vehiculo) ? [texto(vehiculo.placa)] : [],
    ).filter(Boolean);
    const id = texto(valor.id);
    return [{
      id: `cliente-${id}`,
      categoria: "Cliente",
      titulo: nombre || "Cliente sin nombre",
      detalle: [telefono, placas.length ? `Vehículos: ${placas.join(", ")}` : ""].filter(Boolean).join(" · "),
      ruta: "/clientes",
      textoBusqueda: [nombre, telefono, texto(valor.correo), ...placas].join(" "),
    }];
  });

  const trabajadores = datos.trabajadores.flatMap((valor) => {
    if (!esObjeto(valor)) return [];
    if (valor.activo === false) return [];
    const nombre = texto(valor.nombre);
    const telefono = texto(valor.telefono);
    const id = texto(valor.id);
    return [{
      id: `trabajador-${id}`,
      categoria: "Trabajador",
      titulo: nombre || "Trabajador sin nombre",
      detalle: telefono,
      ruta: "/mano-obra",
      textoBusqueda: [nombre, telefono, texto(valor.correo)].join(" "),
    }];
  });

  const ventasProducto = (datos.ventas ?? []).flatMap((valor) => {
    if (!esObjeto(valor) || (valor.tipoLinea && valor.tipoLinea !== "venta")) return [];
    const nombre = texto(valor.productoNombre);
    const codigo = texto(valor.productoCodigo);
    if (!nombre && !codigo) return [];
    const fecha = texto(valor.fecha);
    const referencia = [
      texto(valor.referencia),
      texto(valor.descripcion),
      texto(valor.formaPago),
    ].filter(Boolean).join(" · ");
    return [registroProducto(
      `venta-diaria-${texto(valor.id)}`,
      "Venta diaria",
      `${nombre || codigo} · ${texto(valor.referencia) || "Venta"}`,
      fecha,
      valor.cantidad,
      valor.precioVentaUnidad,
      referencia,
      "/ventas",
      nombre,
      codigo,
    )];
  });

  const comprasProducto = (datos.compras ?? []).flatMap((valor) => {
    if (!esObjeto(valor) || valor.estado !== "llegado") return [];
    const nombre = texto(valor.productoNombre);
    const codigo = texto(valor.productoCodigo);
    const fecha = texto(valor.fechaLlegada);
    if ((!nombre && !codigo) || !fecha) return [];
    return [registroProducto(
      `compra-${texto(valor.id)}`,
      "Compra",
      `${nombre || codigo} · Llegada`,
      fecha,
      valor.cantidadRecibida,
      valor.precioCompraRegistrado,
      texto(valor.proveedor) ? `Proveedor: ${texto(valor.proveedor)}` : "",
      "/compras",
      nombre,
      codigo,
    )];
  });

  const lineasCredito = datos.creditos.flatMap((valor) => {
    if (!esObjeto(valor) || !Array.isArray(valor.lineas)) return [];
    const categoria = valor.tipo === "nosdebe" ? "Nos debe" : "Crédito";
    const ruta = valor.tipo === "nosdebe" ? "/nos-debe" : "/creditos";
    return valor.lineas.flatMap((linea) => {
      if (!esObjeto(linea)) return [];
      const nombre = texto(linea.productoNombre);
      const codigo = texto(linea.productoCodigo);
      if ((!nombre && !codigo) || nombre === "Mano de Obra" || nombre === "IVA (19%)") return [];
      const cliente = texto(valor.nombreCliente);
      const factura = texto(valor.concepto);
      const referencia = [cliente, factura, texto(valor.placaVehiculo)]
        .filter(Boolean).join(" · ");
      return [registroProducto(
        `credito-linea-${texto(valor.id)}-${texto(linea.id)}`,
        categoria,
        `${nombre || codigo} · ${factura || cliente || "Registro"}`,
        texto(valor.fechaFactura),
        linea.cantidad,
        linea.precioVenta,
        referencia,
        ruta,
        nombre,
        codigo,
      )];
    });
  });

  const registrosProducto = [
    ...ventasProducto,
    ...comprasProducto,
    ...lineasCredito,
  ].sort((a, b) => (b.fechaOrden ?? "").localeCompare(a.fechaOrden ?? ""));

  return [...creditos, ...clientes, ...trabajadores, ...registrosProducto];
}

export function filtrarBusquedaGlobal(
  registros: readonly RegistroBusquedaGlobal[],
  consulta: string,
  limitePorCategoria = 5,
): RegistroBusquedaGlobal[] {
  const termino = normalizar(consulta.trim());
  if (!termino) return [];
  const terminoNumerico = termino.replace(/\D/g, "");

  const cantidades = new Map<string, number>();
  return registros.filter((registro) => {
    const textoBusqueda = normalizar(registro.textoBusqueda);
    const coincideTexto = textoBusqueda.includes(termino);
    const coincideNumero = terminoNumerico.length >= 2 &&
      textoBusqueda.replace(/\D/g, "").includes(terminoNumerico);
    if (!coincideTexto && !coincideNumero) return false;
    const cantidad = cantidades.get(registro.categoria) ?? 0;
    const limite = registro.esRegistroProducto ? 50 : limitePorCategoria;
    if (cantidad >= limite) return false;
    cantidades.set(registro.categoria, cantidad + 1);
    return true;
  });
}
