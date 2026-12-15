import { describe, expect, it } from "vitest";
import {
  buscarCreditoDuplicadoPorReferencia,
  coincideBusquedaCredito,
} from "./credito-busqueda";

const credito = {
  nombreCliente: "Taller El Éxito",
  concepto: "FAC-2026-0048",
  telefonoCliente: "300 123 4567",
  placaVehiculo: "ABC123",
};

describe("búsqueda de créditos", () => {
  it("encuentra créditos por referencia de factura, sin distinguir mayúsculas", () => {
    expect(coincideBusquedaCredito(credito, "fac-2026-0048")).toBe(true);
    expect(coincideBusquedaCredito(credito, "0048")).toBe(true);
  });

  it("conserva búsqueda por nombre, teléfono y placa", () => {
    expect(coincideBusquedaCredito(credito, "taller el exito")).toBe(true);
    expect(coincideBusquedaCredito(credito, "300123")).toBe(true);
    expect(coincideBusquedaCredito(credito, "abc123")).toBe(true);
  });

  it("advierte duplicados por referencia y cliente, respetando ediciones", () => {
    const registros = [
      { id: 3, concepto: "FAC-12", nombreCliente: "Taller Éxito", valorCredito: 341530 },
      { id: 4, concepto: "FAC-12", nombreCliente: "Otro cliente", valorCredito: 341530 },
    ];

    expect(buscarCreditoDuplicadoPorReferencia(registros, "fac-12", "taller exito", 341530)?.credito.id).toBe(3);
    expect(buscarCreditoDuplicadoPorReferencia(registros, "FAC-12", "Taller Éxito", 341530, 3)).toBeUndefined();
  });

  it("encuentra referencias similares solo cuando coinciden cliente y valor", () => {
    const registros = [
      { id: 8, concepto: "FACTURA 2731", nombreCliente: "ELIECER ZAPATA", valorCredito: 341530 },
    ];

    expect(buscarCreditoDuplicadoPorReferencia(registros, "FACTURA2732", "ELICER ZAPATA", 341530))
      .toMatchObject({ credito: { id: 8 }, tipo: "aproximada" });
    expect(buscarCreditoDuplicadoPorReferencia(registros, "FACTURA2732", "ELICER ZAPATA", 341500)).toBeUndefined();
    expect(buscarCreditoDuplicadoPorReferencia(registros, "FACTURA2835", "ELICER ZAPATA", 341530)).toBeUndefined();
    expect(buscarCreditoDuplicadoPorReferencia(registros, "FACTURA2732", "ELICER ZAPATA", 341530, 8)).toBeUndefined();
  });

  it("detecta la misma referencia normalizada aunque el total haya cambiado", () => {
    const registros = [
      { id: 11, concepto: "FAC-2026-52", nombreCliente: "Taller Éxito", valorCredito: 341530 },
    ];

    expect(
      buscarCreditoDuplicadoPorReferencia(registros, "FAC202652", "Taller Éxito", 300000),
    ).toMatchObject({ credito: { id: 11 }, tipo: "exacta" });
  });

  it("no compara créditos con registros del módulo Nos Debe", () => {
    const registros = [
      { id: 8, tipo: "nosdebe", concepto: "FAC-12", nombreCliente: "Taller Éxito", valorCredito: 341530 },
      { id: 9, tipo: "credito", concepto: "FAC-12", nombreCliente: "Taller Éxito", valorCredito: 341530 },
    ];

    expect(
      buscarCreditoDuplicadoPorReferencia(registros, "FAC-12", "Taller Éxito", 341530, undefined, "credito"),
    ).toMatchObject({ credito: { id: 9 }, tipo: "exacta" });
  });
});
