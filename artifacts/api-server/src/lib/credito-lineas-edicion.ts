export interface LineaCreditoPersistida {
  id: number;
  productoId: number | null;
  cantidad: string | number;
  productoNombre: string;
  productoCodigo: string | null;
  productoMarca: string | null;
  precioVenta: string | number;
  precioCompra: string | number;
  valorAbonado: string | number;
}

export interface LineaCreditoEditada {
  id?: number | null;
  productoId?: number | null;
  cantidad: number;
  productoNombre: string;
  productoCodigo?: string | null;
  productoMarca?: string | null;
  precioVenta: number;
  precioCompra?: number;
  valorAbonado?: number;
}

export interface ErrorValidacionLineaCredito {
  tipo: "conflicto" | "entrada";
  mensaje: string;
}

function centavos(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : Number.NaN;
}

function mismoValor(left: unknown, right: unknown): boolean {
  const normalizar = (value: unknown) => value == null || value === "" ? null : value;
  return normalizar(left) === normalizar(right);
}

export function lineasCreditoSinCambios(
  editadas: LineaCreditoEditada[],
  existentes: LineaCreditoPersistida[],
): boolean {
  if (editadas.length !== existentes.length) return false;

  const existentesPorId = new Map(existentes.map((linea) => [linea.id, linea]));
  const idsEditados = new Set<number>();

  return editadas.every((editada) => {
    const id = Number.isSafeInteger(editada.id) && Number(editada.id) > 0
      ? Number(editada.id)
      : undefined;
    if (id === undefined || idsEditados.has(id)) return false;
    idsEditados.add(id);

    const original = existentesPorId.get(id);
    return Boolean(
      original
      && (editada.productoId ?? null) === (original.productoId ?? null)
      && editada.cantidad === Number(original.cantidad)
      && editada.productoNombre === original.productoNombre
      && mismoValor(editada.productoCodigo, original.productoCodigo)
      && mismoValor(editada.productoMarca, original.productoMarca)
      && centavos(editada.precioVenta) === centavos(original.precioVenta)
      && centavos(editada.precioCompra ?? 0) === centavos(original.precioCompra)
      && centavos(editada.valorAbonado ?? 0) === centavos(original.valorAbonado)
    );
  });
}

export function validarLineasPagadas(
  lineas: LineaCreditoEditada[],
  existentes: LineaCreditoPersistida[],
): ErrorValidacionLineaCredito | undefined {
  const conflicto = (mensaje: string): ErrorValidacionLineaCredito => ({
    tipo: "conflicto",
    mensaje,
  });
  const entradaInvalida = (mensaje: string): ErrorValidacionLineaCredito => ({
    tipo: "entrada",
    mensaje,
  });
  const existentesPorId = new Map(existentes.map((linea) => [linea.id, linea]));
  const idsEnviados = new Set<number>();

  for (const editada of lineas) {
    const id = Number.isSafeInteger(editada.id) && Number(editada.id) > 0
      ? Number(editada.id)
      : undefined;
    if (id !== undefined) {
      if (!existentesPorId.has(id) || idsEnviados.has(id)) {
        return conflicto("Una línea enviada no pertenece al crédito o está repetida.");
      }
      idsEnviados.add(id);
    }

    const original = id === undefined ? undefined : existentesPorId.get(id);
    const abonadoOriginal = original ? centavos(original.valorAbonado) : 0;
    if (centavos(editada.valorAbonado ?? 0) !== abonadoOriginal) {
      return conflicto("No se puede cambiar ni redistribuir el valor pagado de las líneas.");
    }
    if (!original || abonadoOriginal <= 0) continue;

    if ((editada.productoId ?? null) !== (original.productoId ?? null)) {
      return conflicto(`No se puede cambiar el producto de una línea que ya tiene pagos (${original.productoNombre}).`);
    }
    if (!mismoValor(editada.productoCodigo, original.productoCodigo)
      || editada.productoNombre !== original.productoNombre
      || !mismoValor(editada.productoMarca, original.productoMarca)
      || centavos(editada.precioCompra ?? 0) !== centavos(original.precioCompra)) {
      return conflicto(`No se puede reemplazar ni alterar la información del producto pagado (${original.productoNombre}).`);
    }

    const totalOriginal = centavos(Number(original.cantidad) * Number(original.precioVenta));
    if (abonadoOriginal >= totalOriginal) {
      if (Number(editada.cantidad) !== Number(original.cantidad)) {
        return conflicto(`No se puede cambiar la cantidad de un producto totalmente pagado (${original.productoNombre}).`);
      }
      if (centavos(editada.precioVenta) !== centavos(original.precioVenta)) {
        return conflicto(`No se puede cambiar el precio de un producto totalmente pagado (${original.productoNombre}).`);
      }
    }
    const totalEditado = centavos(Number(editada.cantidad) * Number(editada.precioVenta));
    if (!Number.isFinite(totalEditado) || totalEditado < abonadoOriginal) {
      return entradaInvalida(`El total de ${original.productoNombre} no puede ser menor que lo ya abonado (${(abonadoOriginal / 100).toLocaleString("es-CO")}).`);
    }
  }

  for (const original of existentes) {
    if (centavos(original.valorAbonado) > 0 && !idsEnviados.has(original.id)) {
      return conflicto(`No se puede eliminar una línea que tiene pagos registrados (${original.productoNombre}).`);
    }
  }

  return undefined;
}
