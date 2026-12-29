import { describe, expect, it } from "vitest";
import {
  crearRegistrosBusquedaGlobal,
  filtrarBusquedaGlobal,
} from "./busqueda-global";

describe("búsqueda global de registros", () => {
  it("encuentra créditos por factura, clientes por placa y trabajadores por nombre", () => {
    const registros = crearRegistrosBusquedaGlobal({
      creditos: [{ id: 1, nombreCliente: "Taller Éxito", concepto: "FAC-19", placaVehiculo: "ABC123", valorCredito: 100, valorAbonado: 25 }],
      clientes: [{ id: 2, nombre: "Ana Pérez", telefono: "300123", vehiculos: [{ placa: "XYZ456" }] }],
      trabajadores: [{ id: 3, nombre: "José Gómez", telefono: "310000" }],
    });

    expect(filtrarBusquedaGlobal(registros, "fac-19")[0]?.categoria).toBe("Crédito");
    expect(filtrarBusquedaGlobal(registros, "xyz456")[0]?.categoria).toBe("Cliente");
    expect(filtrarBusquedaGlobal(registros, "300123")[0]?.categoria).toBe("Cliente");
    expect(filtrarBusquedaGlobal(registros, "jose gomez")[0]?.categoria).toBe("Trabajador");
  });

  it("limita resultados por categoría", () => {
    const registros = crearRegistrosBusquedaGlobal({
      creditos: Array.from({ length: 8 }, (_, id) => ({
        id,
        nombreCliente: `Cliente ${id}`,
        concepto: `FACTURA-${id}`,
      })),
      clientes: [],
      trabajadores: [],
    });

    expect(filtrarBusquedaGlobal(registros, "factura", 3)).toHaveLength(3);
  });

  it("omite trabajadores inactivos de la búsqueda global", () => {
    const registros = crearRegistrosBusquedaGlobal({
      creditos: [],
      clientes: [],
      trabajadores: [
        { id: 1, nombre: "Ana Activa", activo: true },
        { id: 2, nombre: "Luis Inactivo", activo: false },
      ],
    });

    expect(filtrarBusquedaGlobal(registros, "ana activa")).toHaveLength(1);
    expect(filtrarBusquedaGlobal(registros, "luis inactivo")).toHaveLength(0);
  });

  it("encuentra movimientos del producto en ventas, compras y créditos con fecha y cantidad", () => {
    const registros = crearRegistrosBusquedaGlobal({
      creditos: [{
        id: 8,
        tipo: "nosdebe",
        nombreCliente: "Ana Pérez",
        fechaFactura: "2026-12-20",
        lineas: [{ id: 81, productoNombre: "Filtro Aceite", productoCodigo: "FA-20", cantidad: 2, precioVenta: 12000 }],
      }],
      clientes: [],
      trabajadores: [],
      ventas: [{
        id: 9,
        tipoLinea: "venta",
        fecha: "2026-12-22",
        productoNombre: "Filtro Aceite",
        productoCodigo: "FA-20",
        cantidad: 1,
        precioVentaUnidad: 15000,
        referencia: "FAC-19",
      }],
      compras: [{
        id: 10,
        estado: "llegado",
        fechaLlegada: "2026-12-18",
        productoNombre: "Filtro Aceite",
        productoCodigo: "FA-20",
        cantidadRecibida: 5,
        precioCompraRegistrado: 8000,
        proveedor: "Proveedor Uno",
      }],
    });

    const resultados = filtrarBusquedaGlobal(registros, "FA-20");
    expect(resultados.map((registro) => registro.categoria)).toEqual([
      "Venta diaria",
      "Nos debe",
      "Compra",
    ]);
    expect(resultados[0]?.detalle).toContain("2026-12-22");
    expect(resultados[0]?.detalle).toContain("Cantidad: 1");
    expect(resultados[2]?.detalle).toContain("Proveedor: Proveedor Uno");
  });

  it("no incluye compras pendientes ni filas de mano de obra como historial de producto", () => {
    const registros = crearRegistrosBusquedaGlobal({
      creditos: [{
        id: 1,
        fechaFactura: "2026-12-20",
        lineas: [{ id: 1, productoNombre: "Mano de Obra", productoCodigo: "FA-20", cantidad: 1 }],
      }],
      clientes: [],
      trabajadores: [],
      compras: [{
        id: 2,
        estado: "pendiente",
        productoNombre: "Filtro Aceite",
        productoCodigo: "FA-20",
      }],
      ventas: [{
        id: 3,
        tipoLinea: "manoobra",
        productoNombre: "Filtro Aceite",
        productoCodigo: "FA-20",
      }],
    });

    expect(filtrarBusquedaGlobal(registros, "FA-20").filter((r) => r.esRegistroProducto)).toHaveLength(0);
  });
});
