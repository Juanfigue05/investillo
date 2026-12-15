import { describe, expect, it } from "vitest";
import { seguroPorTrabajador } from "./seguro-trabajadores";

describe("seguro descontado por trabajador", () => {
  it("suma el valor calculado en pesos y no el campo de captura cuando el seguro no aplica", () => {
    const total = seguroPorTrabajador({
      trabajadores: [
        {
          trabajadorId: 7,
          seguro: "30",
          calc: { seguro: 0, aplicaSeguro: false },
        },
      ],
    });

    expect(total.get(7)).toBe(0);
  });

  it("usa el cálculo guardado en pesos para cierres con seguro aplicado", () => {
    const total = seguroPorTrabajador({
      trabajadores: [
        {
          trabajadorId: 7,
          seguro: "30",
          calc: { seguro: 30000, aplicaSeguro: true },
        },
        {
          trabajadorId: 7,
          seguro: "15",
          calc: { seguro: 15000, aplicaSeguro: true },
        },
      ],
    });

    expect(total.get(7)).toBe(45000);
  });

  it("mantiene compatibilidad con los formatos históricos sin cálculo guardado", () => {
    expect(seguroPorTrabajador([{ trabajadorId: 7, seguro: "30" }]).get(7)).toBe(30000);
    expect(seguroPorTrabajador({ trabajadores: [{ trabajadorId: 7, seguro: "15,5" }] }).get(7)).toBe(15500);
  });

  it("reconoce IDs de trabajador serializados como texto en cierres históricos", () => {
    const total = seguroPorTrabajador([
      { trabajadorId: "7", seguro: "30" },
      { trabajadorId: 7, seguro: "15" },
    ]);

    expect(total.get(7)).toBe(45000);
  });
});
