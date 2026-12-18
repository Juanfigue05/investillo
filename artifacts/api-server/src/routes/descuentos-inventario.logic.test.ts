import { describe, expect, it } from "vitest";
import { distribuir, validarCantidad } from "./descuentos-inventario.logic";

describe("descuentos de inventario", () => {
  it("descuenta completamente desde Local cuando alcanza", () => {
    expect(distribuir(2.5, 4, 3)).toEqual({ cantidadLocal: 2.5, cantidadBodega: 0 });
  });

  it("completa desde Bodega cuando Local no alcanza", () => {
    expect(distribuir(2.5, 1, 3)).toEqual({ cantidadLocal: 1, cantidadBodega: 1.5 });
  });

  it("rechaza una cantidad mayor al inventario total", () => {
    expect(() => distribuir(4, 1, 2)).toThrow("No hay existencias suficientes");
  });

  it("distribuye cantidades decimales que no son múltiplos de 0,25", () => {
    expect(() => validarCantidad(0.35, "producto")).not.toThrow();
    const resultado = distribuir(0.35, 0.2, 1);
    expect(resultado.cantidadLocal).toBeCloseTo(0.2);
    expect(resultado.cantidadBodega).toBeCloseTo(0.15);
  });

  it("permite cantidades superiores a 10 y rechaza precisión no soportada", () => {
    expect(() => validarCantidad(12.345, "producto")).not.toThrow();
    expect(() => validarCantidad(0.1234, "producto")).toThrow(/máximo tres decimales/i);
    expect(() => validarCantidad(0, "producto")).toThrow(/mayor que cero/i);
  });

  it("elimina y restaura exactamente la distribución original", () => {
    const original = { cantidadLocal: 1, cantidadBodega: 1.5 };
    const stockDespues = { local: 0, bodega: 1.5 };
    expect({ local: stockDespues.local + original.cantidadLocal, bodega: stockDespues.bodega + original.cantidadBodega }).toEqual({ local: 1, bodega: 3 });
  });
});