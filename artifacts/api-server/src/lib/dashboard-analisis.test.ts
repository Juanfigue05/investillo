import { describe, expect, it } from "vitest";
import {
  listarPeriodosReporte,
  obtenerRangoMesCreditos,
  resumirCreditosMes,
  resumirReporte,
  validarRangoReporte,
} from "./dashboard-analisis";

describe("resumen mensual de créditos del dashboard", () => {
  it("valida el mes y calcula correctamente sus días", () => {
    expect(obtenerRangoMesCreditos("2024-02")).toEqual({ desde: "2024-02-01", hasta: "2024-02-29" });
    expect(obtenerRangoMesCreditos("2026-11")).toEqual({ desde: "2026-11-01", hasta: "2026-11-30" });
    expect(obtenerRangoMesCreditos("2026-00")).toBeNull();
  });

  describe("informes del dashboard", () => {
    it("valida fechas y genera períodos de calendario completos", () => {
      expect(validarRangoReporte("2025-12-31", "2026-01-02")).toBe(true);
      expect(validarRangoReporte("2025-02-29", "2025-03-01")).toBe(false);
      expect(listarPeriodosReporte("2025-12-31", "2026-01-02", "dia").map((item) => item.periodo))
        .toEqual(["2025-12-31", "2026-01-01", "2026-01-02"]);
      expect(listarPeriodosReporte("2026-03-11", "2026-03-16", "semana").map((item) => item.periodo))
        .toEqual(["2026-03-09", "2026-03-16"]);
      expect(listarPeriodosReporte("2026-01-01", "2026-06-30", "trimestre").map((item) => item.etiqueta))
        .toEqual(["Trimestre 1 · 2026", "Trimestre 2 · 2026"]);
      expect(listarPeriodosReporte("2026-01-01", "2026-12-31", "semestre").map((item) => item.etiqueta))
        .toEqual(["Semestre 1 · 2026", "Semestre 2 · 2026"]);
      expect(listarPeriodosReporte("2025-11-15", "2026-02-01", "anio").map((item) => item.periodo))
        .toEqual(["2025-01-01", "2026-01-01"]);
    });

    it("separa efectivo recibido, compras recibidas y cartera pendiente", () => {
      const periodos = listarPeriodosReporte("2026-01-01", "2026-01-31", "mes");
      expect(resumirReporte(periodos, "mes", [
        { fecha: "2026-01-02", tipoLinea: "venta", precioVentaTotal: "100.25" },
        { fecha: "2026-01-03", tipoLinea: "manoobra", precioVentaTotal: "20" },
        { fecha: "2026-01-04", tipoLinea: "credito", precioVentaTotal: "999" },
      ], [
        { fechaLlegada: "2026-01-05", cantidadRecibida: "2.5", precioCompraRegistrado: "10" },
      ], [
        { fechaFactura: "2026-01-06", valorCredito: "80", valorAbonado: "30" },
      ])).toEqual([{
        periodo: "2026-01-01",
        etiqueta: "enero de 2026",
        ventasRegistradas: 120.25,
        comprasRecibidas: 25,
        creditosFacturados: 80,
        saldoPendienteActual: 50,
        cantidadVentas: 2,
        cantidadCompras: 1,
        cantidadCreditos: 1,
        creditosPendientes: 1,
      }]);
    });
  });

  it("incluye los créditos pagados en el total y excluye sus saldos del pendiente", () => {
    expect(resumirCreditosMes([
      { valorCredito: "100.50", valorAbonado: "100.50" },
      { valorCredito: "250", valorAbonado: "50" },
      { valorCredito: 10, valorAbonado: 12 },
    ])).toEqual({
      totalCreditosMes: 360.5,
      saldoPendienteMes: 200,
      cantidadCreditosMes: 3,
      cantidadPendientesMes: 1,
    });
  });
});
