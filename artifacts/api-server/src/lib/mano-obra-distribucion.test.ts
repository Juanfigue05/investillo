import { describe, expect, it } from "vitest";
import { distribucionTrabajadoresSinCambios } from "./mano-obra-distribucion";

const distribucion = [
  { trabajadorId: 1, trabajadorNombre: "Ana", valor: "60000" },
  { trabajadorId: 2, trabajadorNombre: "Luis", valor: "40000" },
];

describe("comparación de distribución de mano de obra", () => {
  it("reconoce distribuciones idénticas aunque cambie el orden", () => {
    expect(
      distribucionTrabajadoresSinCambios(distribucion, [
        { trabajadorId: 2, trabajadorNombre: "Luis", valor: 40000 },
        { trabajadorId: 1, trabajadorNombre: "Ana", valor: 60000 },
      ]),
    ).toBe(true);
  });

  it("detecta cambios de valor, trabajador, nombre o cantidad", () => {
    expect(
      distribucionTrabajadoresSinCambios(distribucion, [
        { trabajadorId: 1, trabajadorNombre: "Ana", valor: 60001 },
        { trabajadorId: 2, trabajadorNombre: "Luis", valor: 39999 },
      ]),
    ).toBe(false);
    expect(
      distribucionTrabajadoresSinCambios(distribucion, [
        { trabajadorId: 1, trabajadorNombre: "Ana María", valor: 60000 },
        { trabajadorId: 2, trabajadorNombre: "Luis", valor: 40000 },
      ]),
    ).toBe(false);
    expect(
      distribucionTrabajadoresSinCambios(distribucion, [
        { trabajadorId: 1, trabajadorNombre: "Ana", valor: 60000 },
      ]),
    ).toBe(false);
  });
});
