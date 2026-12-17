import assert from "node:assert/strict";
import test from "node:test";
import { crearVentaDiariaDesdeConsulta } from "./venta-desde-consulta";

test("crea una venta con referencia, precios y cantidad de la consulta", () => {
  assert.deepEqual(
    crearVentaDiariaDesdeConsulta(
      {
        id: 12,
        nombre: "Tornillo",
        codigo: "TOR-12",
        marca: "Acme",
        precioCompra: 125,
        precioVentaSinIva: 700,
      },
      3,
      "2026-12-17",
      "VENTA MOSTRADOR",
    ),
    {
      fecha: "2026-12-17",
      referencia: "VENTA MOSTRADOR",
      tipoLinea: "venta",
      productoId: 12,
      productoNombre: "Tornillo",
      productoCodigo: "TOR-12",
      productoMarca: "Acme",
      cantidad: 3,
      precioCompraUnidad: 125,
      precioVentaUnidad: 700,
      precioVentaTotal: 2100,
      beneficio: 1725,
      formaPago: "efectivo",
    },
  );
});

test("rechaza referencias vacías y cantidades que no se pueden vender", () => {
  const producto = {
    id: 12,
    nombre: "Tornillo",
    precioCompra: 125,
    precioVentaSinIva: 700,
  };

  assert.throws(
    () => crearVentaDiariaDesdeConsulta(producto, 1, "2026-12-17", "  "),
    /No\. Remisión \/ Ref/,
  );
  assert.throws(
    () => crearVentaDiariaDesdeConsulta(producto, 0, "2026-12-17", "VENTA"),
    /cantidad debe ser mayor que cero/,
  );
  assert.throws(
    () =>
      crearVentaDiariaDesdeConsulta(
        { ...producto, precioCompra: 0 },
        1,
        "2026-12-17",
        "VENTA",
      ),
    /precio de compra debe ser mayor que cero/,
  );
});
