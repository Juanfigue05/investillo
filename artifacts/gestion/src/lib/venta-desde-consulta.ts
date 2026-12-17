import type { VentaDiariaInput } from "@workspace/api-client-react";

export interface ProductoConsultaVenta {
  id: number;
  nombre: string;
  codigo?: string | null;
  marca?: string | null;
  precioCompra: number;
  precioVentaSinIva: number;
}

export function crearVentaDiariaDesdeConsulta(
  producto: ProductoConsultaVenta,
  cantidad: number,
  fecha: string,
  referencia: string,
): VentaDiariaInput {
  const referenciaLimpia = referencia.trim();
  if (!referenciaLimpia) {
    throw new Error("Escribe el No. Remisión / Ref.");
  }
  if (!Number.isFinite(cantidad) || cantidad <= 0) {
    throw new Error("La cantidad debe ser mayor que cero.");
  }
  if (!Number.isFinite(producto.precioCompra) || producto.precioCompra <= 0) {
    throw new Error("El precio de compra debe ser mayor que cero.");
  }
  if (!Number.isFinite(producto.precioVentaSinIva) || producto.precioVentaSinIva < 0) {
    throw new Error("El precio de venta no es válido.");
  }

  const precioVentaTotal = producto.precioVentaSinIva * cantidad;
  if (!Number.isFinite(precioVentaTotal)) {
    throw new Error("El total de venta no es válido.");
  }
  return {
    fecha,
    referencia: referenciaLimpia,
    tipoLinea: "venta",
    productoId: producto.id,
    productoNombre: producto.nombre,
    productoCodigo: producto.codigo || undefined,
    productoMarca: producto.marca || undefined,
    cantidad,
    precioCompraUnidad: producto.precioCompra,
    precioVentaUnidad: producto.precioVentaSinIva,
    precioVentaTotal,
    beneficio: precioVentaTotal - producto.precioCompra * cantidad,
    formaPago: "efectivo",
  };
}
