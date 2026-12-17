import { describe, expect, it } from "vitest";
import {
  lineasCreditoSinCambios,
  validarLineasPagadas,
  type LineaCreditoEditada,
  type LineaCreditoPersistida,
} from "./credito-lineas-edicion";

const original: LineaCreditoPersistida = {
  id: 4,
  productoId: 12,
  productoNombre: "Producto",
  productoCodigo: "P-12",
  productoMarca: "Marca",
  cantidad: "1",
  precioVenta: "15000",
  precioCompra: "9000",
  valorAbonado: "10000",
};

function editar(cambios: Partial<LineaCreditoEditada> = {}): LineaCreditoEditada {
  return {
    id: original.id,
    productoId: original.productoId,
    productoCodigo: original.productoCodigo,
    productoNombre: original.productoNombre,
    productoMarca: original.productoMarca,
    cantidad: Number(original.cantidad),
    precioVenta: Number(original.precioVenta),
    precioCompra: Number(original.precioCompra),
    valorAbonado: Number(original.valorAbonado),
    ...cambios,
  };
}

describe("validación de líneas pagadas de créditos", () => {
  it("reconoce líneas sin cambios aunque cambie el formato numérico de entrada", () => {
    expect(lineasCreditoSinCambios([editar()], [original])).toBe(true);
    expect(
      lineasCreditoSinCambios(
        [editar({ precioVenta: 15000.004, precioCompra: 9000.004 })],
        [original],
      ),
    ).toBe(true);
  });

  it("detecta cambios, líneas nuevas y líneas repetidas", () => {
    expect(lineasCreditoSinCambios([editar({ cantidad: 2 })], [original])).toBe(false);
    expect(lineasCreditoSinCambios([editar(), { ...editar(), id: undefined }], [original])).toBe(false);
    expect(lineasCreditoSinCambios([editar(), editar()], [original])).toBe(false);
  });

  it("permite cambiar cantidad y precio de una línea parcial si el total no baja del abono", () => {
    expect(validarLineasPagadas([editar({ cantidad: 2, precioVenta: 7000 })], [original])).toBeUndefined();
  });

  it("rechaza que una línea parcial quede por debajo del monto abonado", () => {
    expect(validarLineasPagadas([editar({ cantidad: 1, precioVenta: 9999 })], [original]))
      .toMatchObject({ tipo: "entrada", mensaje: expect.stringContaining("no puede ser menor") });
  });

  it("no permite cambiar cantidad ni precio de una línea totalmente pagada", () => {
    const pagado = { ...original, cantidad: "1", valorAbonado: "15000" };
    expect(validarLineasPagadas([editar({ cantidad: 1, valorAbonado: 15000 })], [pagado])).toBeUndefined();
    expect(validarLineasPagadas([editar({ cantidad: 2, valorAbonado: 15000 })], [pagado]))
      .toMatchObject({ tipo: "conflicto", mensaje: expect.stringContaining("No se puede cambiar la cantidad") });
    expect(validarLineasPagadas([editar({ cantidad: 0.5, valorAbonado: 15000 })], [pagado]))
      .toMatchObject({ tipo: "conflicto", mensaje: expect.stringContaining("No se puede cambiar la cantidad") });
    expect(validarLineasPagadas([editar({ precioVenta: 16000, valorAbonado: 15000 })], [pagado]))
      .toMatchObject({ tipo: "conflicto", mensaje: expect.stringContaining("No se puede cambiar el precio") });
  });

  it("no permite quitar ni reemplazar una línea con pagos", () => {
    expect(validarLineasPagadas([], [original]))
      .toMatchObject({ tipo: "conflicto", mensaje: expect.stringContaining("No se puede eliminar") });
    expect(validarLineasPagadas([editar({ productoId: 13 })], [original]))
      .toMatchObject({ tipo: "conflicto", mensaje: expect.stringContaining("No se puede cambiar el producto") });
  });

  it("permite que una línea parcial iguale el monto abonado y quede saldada", () => {
    expect(validarLineasPagadas([editar({ precioVenta: 10000 })], [original])).toBeUndefined();
  });
});
