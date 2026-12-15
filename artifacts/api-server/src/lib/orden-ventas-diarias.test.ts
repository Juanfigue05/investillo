import { describe, expect, it } from "vitest";
import {
  compararVentasPorOrden,
  reconciliarVentasEnOrden,
} from "./orden-ventas-diarias";

describe("orden de ventas diarias", () => {
  it("conserva los IDs y posiciones de las filas editadas", () => {
    expect(reconciliarVentasEnOrden(
      [10, 20, 30, 40, 50],
      new Set([20, 40]),
      [20, 40],
    )).toEqual([10, 20, 30, 40, 50]);
  });

  it("coloca las filas nuevas debajo del último elemento del mismo crédito", () => {
    expect(reconciliarVentasEnOrden(
      [10, 20, 30, 40, 50],
      new Set([20, 40]),
      [20, 40, 401],
    )).toEqual([10, 20, 30, 40, 401, 50]);
  });

  it("usa como ancla una fila histórica del crédito aunque no se reconstruya", () => {
    expect(reconciliarVentasEnOrden(
      [10, 20, 30, 40],
      new Set([20]),
      [20, 201],
      new Set([20, 30]),
    )).toEqual([10, 20, 30, 201, 40]);
  });

  it("quita filas obsoletas sin alterar el orden de las ventas restantes", () => {
    expect(reconciliarVentasEnOrden(
      [10, 20, 30, 40],
      new Set([20, 30]),
      [30],
    )).toEqual([10, 30, 40]);
  });

  it("ordena las filas según el mismo criterio usado por Ventas Diarias", () => {
    const filas = [
      { id: 3, orden: null, creadoEn: "2026-01-01T10:00:00Z" },
      { id: 1, orden: 1, creadoEn: "2026-01-01T12:00:00Z" },
      { id: 2, orden: 0, creadoEn: "2026-01-01T13:00:00Z" },
    ];

    expect([...filas].sort(compararVentasPorOrden).map((fila) => fila.id)).toEqual([2, 1, 3]);
  });
});
