import "../lib/solo-base-de-pruebas";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { db, pool } from "@workspace/db";
import { distribucionesTable, manoObraTable, trabajadoresTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import app from "../app";
import {
  claveBloqueoGlobalOrdenVentas,
  claveBloqueoOrdenVentas,
} from "../lib/orden-ventas-diarias";

const creditosCreados: number[] = [];
const clientesCreados: number[] = [];
const trabajadoresCreados: number[] = [];
const operacionesCreadas: string[] = [];

afterEach(async () => {
  for (const id of creditosCreados.splice(0)) {
    await request(app).delete(`/api/creditos/${id}`);
  }
  for (const id of clientesCreados.splice(0)) {
    await request(app).delete(`/api/clientes/${id}`);
  }
  for (const id of trabajadoresCreados.splice(0)) {
    await db.delete(trabajadoresTable).where(eq(trabajadoresTable.id, id));
  }
  for (const operationId of operacionesCreadas.splice(0)) {
    await pool.query("DELETE FROM eventos_sincronizacion WHERE operation_id = $1", [operationId]);
    await pool.query("DELETE FROM operaciones_sincronizadas WHERE operation_id = $1", [operationId]);
  }
});

async function esperarBloqueoAdvisory(): Promise<void> {
  const limite = Date.now() + 5_000;
  while (Date.now() < limite) {
    const resultado = await pool.query<{ cantidad: string }>(
      `SELECT COUNT(*)::text AS cantidad
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND wait_event = 'advisory'
          AND query LIKE '%pg_advisory_xact_lock%'`,
    );
    if (Number(resultado.rows[0]?.cantidad) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("La operación no llegó a esperar el bloqueo de orden por fecha");
}

describe("GET /api/creditos", () => {
  it("devuelve varios créditos con sus líneas asociadas", async () => {
    const conceptos = [
      `TEST-LISTA-CREDITO-A-${Date.now()}`,
      `TEST-LISTA-CREDITO-B-${Date.now()}`,
    ];
    const creados = await Promise.all(
      conceptos.map((concepto, index) =>
        request(app)
          .post("/api/creditos")
          .send({
            tipo: "credito",
            concepto,
            fechaFactura: new Date().toISOString().slice(0, 10),
            nombreCliente: `Cliente Test Lista ${index}`,
            valorCredito: 100,
            lineas: [
              {
                productoNombre: `Línea Test Lista ${index}`,
                cantidad: 1,
                precioVenta: 100,
                precioCompra: 0,
              },
            ],
          }),
      ),
    );

    for (const creado of creados) {
      expect(creado.status).toBe(201);
      creditosCreados.push(creado.body.id as number);
    }

    const respuesta = await request(app).get("/api/creditos?tipo=credito");

    expect(respuesta.status).toBe(200);
    const encontrados = respuesta.body.filter(
      (credito: { concepto: string | null }) =>
        credito.concepto !== null && conceptos.includes(credito.concepto),
    );
    expect(encontrados).toHaveLength(2);
    const lineasPorConcepto = Object.fromEntries(
      encontrados.map(
        (credito: {
          concepto: string;
          lineas: { productoNombre: string }[];
        }) => [
          credito.concepto,
          credito.lineas.map((linea) => linea.productoNombre),
        ],
      ),
    );
    expect(lineasPorConcepto).toEqual(
      Object.fromEntries(
        conceptos.map((concepto, index) => [
          concepto,
          [`Línea Test Lista ${index}`],
        ]),
      ),
    );
  });
});

describe("PUT /api/creditos/:id en Nos Debe", () => {
  it("permite 10 ítems y rechaza el undécimo al contar servicios", async () => {
    const lineas = Array.from({ length: 10 }, (_, index) => ({
      productoNombre: `Producto límite ${index} ${Date.now()}`,
      cantidad: 1,
      precioVenta: 1,
      precioCompra: 0,
    }));
    const basePayload = {
      tipo: "nosdebe",
      fechaFactura: new Date().toISOString().slice(0, 10),
      nombreCliente: `Cliente límite ${Date.now()}`,
      valorCredito: 10,
      lineas,
    };

    const alLimite = await request(app)
      .post("/api/creditos")
      .send(basePayload);
    expect(alLimite.status).toBe(201);
    creditosCreados.push(alLimite.body.id as number);

    const excedido = await request(app)
      .post("/api/creditos")
      .send({
        ...basePayload,
        manoObra: { valor: 1 },
      });
    expect(excedido.status).toBe(400);
    expect(excedido.body.error).toMatch(/máximo 10 ítems/i);

    const creditoRegularSinLimite = await request(app)
      .post("/api/creditos")
      .send({
        ...basePayload,
        tipo: "credito",
        concepto: `Crédito sin límite ${Date.now()}`,
        valorCredito: 11,
        lineas: [
          ...lineas,
          {
            productoNombre: "Producto 11",
            cantidad: 1,
            precioVenta: 1,
            precioCompra: 0,
          },
        ],
      });
    expect(creditoRegularSinLimite.status).toBe(201);
    creditosCreados.push(creditoRegularSinLimite.body.id as number);
  });

  it("rechaza agregar una línea y permite actualizar las líneas existentes", async () => {
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "nosdebe",
        fechaFactura: new Date().toISOString().slice(0, 10),
        nombreCliente: `Cliente Test Edición ${Date.now()}`,
        valorCredito: 20,
        lineas: [{
          productoNombre: "Producto existente",
          productoCodigo: "EXISTENTE",
          cantidad: 2,
          precioVenta: 10,
          precioCompra: 4,
        }],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);
    const lineaExistente = creado.body.lineas[0];
    const basePayload = {
      tipo: "nosdebe",
      fechaFactura: creado.body.fechaFactura,
      nombreCliente: creado.body.nombreCliente,
      valorCredito: 30,
      lineas: [{
        id: lineaExistente.id,
        productoId: lineaExistente.productoId,
        productoNombre: lineaExistente.productoNombre,
        productoCodigo: lineaExistente.productoCodigo,
        productoMarca: lineaExistente.productoMarca,
        cantidad: 2,
        precioVenta: 15,
        precioCompra: lineaExistente.precioCompra,
        valorAbonado: lineaExistente.valorAbonado,
      }],
    };

    const agregado = await request(app)
      .put(`/api/creditos/${creado.body.id}`)
      .send({
        ...basePayload,
        valorCredito: 40,
        lineas: [
          ...basePayload.lineas,
          {
            productoNombre: "Producto nuevo no permitido",
            cantidad: 1,
            precioVenta: 10,
            precioCompra: 0,
          },
        ],
      });
    expect(agregado.status).toBe(400);
    expect(agregado.body.error).toMatch(/solo se permite ajustar cantidad y valor/i);

    const actualizado = await request(app)
      .put(`/api/creditos/${creado.body.id}`)
      .send(basePayload);
    expect(actualizado.status).toBe(200);
    expect(actualizado.body.valorCredito).toBe(30);
    expect(actualizado.body.lineas).toMatchObject([
      { id: lineaExistente.id, cantidad: 2, precioVenta: 15 },
    ]);
  });

  it("recalcula proporcionalmente los trabajadores al editar el valor de mano de obra", async () => {
    const [trabajadorUno, trabajadorDos] = await db.insert(trabajadoresTable).values([
      { nombre: `Trabajador Nos Debe Uno ${Date.now()}` },
      { nombre: `Trabajador Nos Debe Dos ${Date.now()}` },
    ]).returning({ id: trabajadoresTable.id });
    trabajadoresCreados.push(trabajadorUno.id, trabajadorDos.id);
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "nosdebe",
        fechaFactura: new Date().toISOString().slice(0, 10),
        nombreCliente: `Cliente Mano Obra ${Date.now()}`,
        valorCredito: 100,
        lineas: [{
          productoNombre: "Mano de Obra",
          cantidad: 1,
          precioVenta: 100,
          precioCompra: 0,
        }],
        manoObra: {
          valor: 100,
          trabajadores: [
            { id: trabajadorUno.id, valor: 75 },
            { id: trabajadorDos.id, valor: 25 },
          ],
        },
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);
    const servicioCreado = await db.select()
      .from(manoObraTable)
      .where(eq(manoObraTable.creditoId, creado.body.id));
    const creditoList = await request(app).get("/api/creditos?tipo=nosdebe");
    const credito = creditoList.body.find((item: { id: number }) => item.id === creado.body.id);
    expect(credito.manoObra.id).toBe(servicioCreado[0]?.id);

    const linea = creado.body.lineas[0];
    const actualizado = await request(app)
      .put(`/api/creditos/${creado.body.id}`)
      .send({
        tipo: "nosdebe",
        fechaFactura: creado.body.fechaFactura,
        nombreCliente: creado.body.nombreCliente,
        valorCredito: 200,
        lineas: [{
          id: linea.id,
          productoId: linea.productoId,
          productoNombre: linea.productoNombre,
          productoCodigo: linea.productoCodigo,
          productoMarca: linea.productoMarca,
          cantidad: linea.cantidad,
          precioVenta: 200,
          precioCompra: linea.precioCompra,
          valorAbonado: linea.valorAbonado,
        }],
        manoObra: {
          id: servicioCreado[0]?.id,
          valor: 200,
        },
      });

    expect(actualizado.status).toBe(200);
    const distribuciones = await db.select({
      trabajadorId: distribucionesTable.trabajadorId,
      valor: distribucionesTable.valor,
    }).from(distribucionesTable)
      .where(eq(distribucionesTable.manoObraId, servicioCreado[0]!.id));
    expect(Object.fromEntries(
      distribuciones.map((distribucion) => [
        distribucion.trabajadorId,
        Number(distribucion.valor),
      ]),
    )).toEqual({
      [trabajadorUno.id]: 150,
      [trabajadorDos.id]: 50,
    });
  });
});

describe("PUT /api/creditos/reordenar", () => {
  it("permite ordenar un crédito según su fecha de factura, aunque se haya creado hoy", async () => {
    const fechaFactura = "2000-01-01";
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-ORDEN-FECHA-FACTURA-${Date.now()}`,
        fechaFactura,
        nombreCliente: "Cliente Test Fecha Factura",
        valorCredito: 10,
        lineas: [
          {
            productoNombre: "Línea con fecha anterior",
            cantidad: 1,
            precioVenta: 10,
            precioCompra: 0,
          },
        ],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);

    const respuesta = await request(app)
      .put("/api/creditos/reordenar")
      .send({ ids: [creado.body.id], fecha: fechaFactura });

    expect(respuesta.status).toBe(200);
  });
});

describe("GET /api/creditos/:id", () => {
  it("ordena de forma estable créditos con la misma fecha", async () => {
    const fechaFactura = new Date().toISOString().slice(0, 10);
    const idsCreados: number[] = [];

    for (const concepto of ["TEST-ORDEN-A", "TEST-ORDEN-B"]) {
      const creado = await request(app)
        .post("/api/creditos")
        .send({
          tipo: "credito",
          concepto: `${concepto}-${Date.now()}-${crypto.randomUUID()}`,
          fechaFactura,
          nombreCliente: "Cliente Test Orden",
          valorCredito: 10,
          lineas: [
            {
              productoNombre: concepto,
              cantidad: 1,
              precioVenta: 10,
              precioCompra: 0,
            },
          ],
        });

      expect(creado.status).toBe(201);
      creditosCreados.push(creado.body.id as number);
      idsCreados.push(creado.body.id as number);
    }

    const respuesta = await request(app).get("/api/creditos?tipo=credito");
    const idsDevueltos = respuesta.body
      .filter((credito: { id: number }) => idsCreados.includes(credito.id))
      .map((credito: { id: number }) => credito.id);

    expect(respuesta.status).toBe(200);
    expect(idsDevueltos).toEqual(idsCreados);
  });

  it("devuelve el crédito y sus líneas con los mismos IDs del POST", async () => {
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-GET-CREDITO-${Date.now()}`,
        fechaFactura: new Date().toISOString().slice(0, 10),
        nombreCliente: "Cliente Test GET",
        valorCredito: 120,
        lineas: [
          {
            productoNombre: "Línea GET A",
            cantidad: 1,
            precioVenta: 50,
            precioCompra: 0,
          },
          {
            productoNombre: "Línea GET B",
            cantidad: 1,
            precioVenta: 70,
            precioCompra: 0,
          },
        ],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);

    const respuesta = await request(app).get(`/api/creditos/${creado.body.id}`);

    expect(respuesta.status).toBe(200);
    expect(respuesta.body).toEqual(creado.body);
    expect(respuesta.body.id).toBe(creado.body.id);
    expect(respuesta.body.lineas).toHaveLength(2);
    expect(respuesta.body.lineas.map((linea: { id: number }) => linea.id)).toEqual(
      creado.body.lineas.map((linea: { id: number }) => linea.id),
    );
  });

  it("vincula el crédito con un cliente registrado de nombre y teléfono coincidentes", async () => {
    const nombre = `Cliente con cuenta ${Date.now()}`;
    const telefono = `310${Date.now().toString().slice(-7)}`;
    const cliente = await request(app)
      .post("/api/clientes")
      .send({ nombre, telefono });

    expect(cliente.status).toBe(201);
    clientesCreados.push(cliente.body.id as number);

    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-CLIENTE-CREDITO-${Date.now()}`,
        fechaFactura: new Date().toISOString().slice(0, 10),
        nombreCliente: nombre,
        telefonoCliente: telefono,
        valorCredito: 100,
        lineas: [
          {
            productoNombre: "Línea vinculada",
            cantidad: 1,
            precioVenta: 100,
            precioCompra: 0,
          },
        ],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);
    expect(creado.body.clienteId).toBe(cliente.body.id);
  });

  it("no incluye metadatos de sincronización en la respuesta GET", async () => {
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-GET-CREDITO-SYNC-${Date.now()}`,
        fechaFactura: new Date().toISOString().slice(0, 10),
        nombreCliente: "Cliente Test GET",
        valorCredito: 100,
        lineas: [
          {
            productoNombre: "Línea GET Sync",
            cantidad: 1,
            precioVenta: 100,
            precioCompra: 0,
          },
        ],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);

    const respuesta = await request(app).get(`/api/creditos/${creado.body.id}`);

    expect(respuesta.status).toBe(200);
    expect(
      Object.keys(respuesta.body).filter((campo) => campo.startsWith("_sync")),
    ).toEqual([]);
  });

  it("responde 404 cuando el crédito no existe", async () => {
    const respuesta = await request(app).get("/api/creditos/2147483647");

    expect(respuesta.status).toBe(404);
  });

  it("responde 404 cuando el ID supera el rango de la base de datos", async () => {
    const respuesta = await request(app).get("/api/creditos/2147483648");

    expect(respuesta.status).toBe(404);
  });

  it("responde 400 cuando el ID no es numérico", async () => {
    const respuesta = await request(app).get("/api/creditos/no-es-id");

    expect(respuesta.status).toBe(400);
  });

  it("rechaza un abono inicial mayor que el crédito o una de sus líneas", async () => {
    const hoy = new Date().toISOString().slice(0, 10);
    const abonoMayorAlCredito = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-ABONO-MAYOR-CREDITO-${Date.now()}`,
        fechaFactura: hoy,
        nombreCliente: "Cliente Test Abono Inicial",
        valorCredito: 100,
        valorAbonado: 100.01,
        abonoInicialFecha: hoy,
        lineas: [
          {
            productoNombre: "Línea de cien",
            cantidad: 1,
            precioVenta: 100,
            precioCompra: 0,
            valorAbonado: 100.01,
          },
        ],
      });

    expect(abonoMayorAlCredito.status).toBe(400);
    expect(abonoMayorAlCredito.body.error).toMatch(/no puede superar el valor del crédito/i);

    const abonoMayorALinea = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-ABONO-MAYOR-LINEA-${Date.now()}`,
        fechaFactura: hoy,
        nombreCliente: "Cliente Test Abono Línea",
        valorCredito: 100,
        valorAbonado: 60,
        abonoInicialFecha: hoy,
        lineas: [
          {
            productoNombre: "Primera línea",
            cantidad: 1,
            precioVenta: 50,
            precioCompra: 0,
            valorAbonado: 51,
          },
          {
            productoNombre: "Segunda línea",
            cantidad: 1,
            precioVenta: 50,
            precioCompra: 0,
            valorAbonado: 9,
          },
        ],
      });

    expect(abonoMayorALinea.status).toBe(400);
    expect(abonoMayorALinea.body.error).toMatch(/no puede superar el valor de esa línea/i);
  });

  it("rechaza pagos que exceden el saldo y no permite modificar el acumulado por PUT", async () => {
    const hoy = new Date().toISOString().slice(0, 10);
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "nosdebe",
        fechaFactura: hoy,
        nombreCliente: "Cliente Test Tope de Abono",
        valorCredito: 100,
        valorAbonado: 90,
        abonoInicialFecha: hoy,
        lineas: [
          {
            productoNombre: "Servicio de cien",
            cantidad: 1,
            precioVenta: 100,
            precioCompra: 0,
            valorAbonado: 90,
          },
        ],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);
    const linea = creado.body.lineas[0] as {
      id: number;
      productoNombre: string;
      cantidad: number;
      precioVenta: number;
      precioCompra: number;
      valorAbonado: number;
    };

    const pagoExcedido = await request(app)
      .post(`/api/creditos/${creado.body.id}/abono`)
      .send({ valor: 10.01, lineas: [{ lineaId: linea.id, valor: 10.01 }] });
    expect(pagoExcedido.status).toBe(400);

    const acumuladoExcedido = await request(app)
      .put(`/api/creditos/${creado.body.id}`)
      .send({ valorAbonado: 100.01 });
    expect(acumuladoExcedido.status).toBe(400);
    expect(acumuladoExcedido.body.error).toMatch(/no pueden superar el valor del crédito/i);

    const totalReducido = await request(app)
      .put(`/api/creditos/${creado.body.id}`)
      .send({
        valorCredito: 80,
        lineas: [{ ...linea, precioVenta: 80, valorAbonado: 90 }],
      });
    expect(totalReducido.status).toBe(400);
  });

  it("responde conflicto al intentar cambiar una línea totalmente pagada", async () => {
    const hoy = new Date().toISOString().slice(0, 10);
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: `TEST-LINEA-PAGADA-${Date.now()}`,
        fechaFactura: hoy,
        nombreCliente: "Cliente Test Línea Pagada",
        valorCredito: 100,
        valorAbonado: 100,
        abonoInicialFecha: hoy,
        lineas: [{
          productoNombre: "Producto totalmente pagado",
          cantidad: 1,
          precioVenta: 100,
          precioCompra: 0,
          valorAbonado: 100,
        }],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);
    const linea = creado.body.lineas[0];
    const respuesta = await request(app)
      .put(`/api/creditos/${creado.body.id}`)
      .send({
        valorCredito: 100,
        valorAbonado: 100,
        lineas: [{
          ...linea,
          cantidad: 2,
          precioVenta: 50,
        }],
      });

    expect(respuesta.status).toBe(409);
    expect(respuesta.body.error).toMatch(/no se puede cambiar la cantidad/i);
  });

  it("permite conceptos repetidos en facturas y deja al usuario confirmar coincidencias", async () => {
    const hoy = new Date().toISOString().slice(0, 10);
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "FACTURA-UNICA-2026",
        fechaFactura: hoy,
        nombreCliente: "Taller Éxito",
        valorCredito: 100,
        lineas: [{
          productoNombre: "Producto existente",
          cantidad: 1,
          precioVenta: 100,
          precioCompra: 0,
        }],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);

    const duplicadoAlCrear = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "factura unica 2026",
        fechaFactura: hoy,
        nombreCliente: "Taller Exitoo",
        valorCredito: 80,
        lineas: [{
          productoNombre: "Producto duplicado",
          cantidad: 1,
          precioVenta: 80,
          precioCompra: 0,
        }],
      });
    expect(duplicadoAlCrear.status).toBe(201);
    creditosCreados.push(duplicadoAlCrear.body.id as number);

    const otroCredito = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto: "FACTURA-DIFERENTE-2026",
        fechaFactura: hoy,
        nombreCliente: "Taller Éxito",
        valorCredito: 50,
        lineas: [{
          productoNombre: "Producto diferente",
          cantidad: 1,
          precioVenta: 50,
          precioCompra: 0,
        }],
      });
    expect(otroCredito.status).toBe(201);
    creditosCreados.push(otroCredito.body.id as number);

    const duplicadoAlEditar = await request(app)
      .put(`/api/creditos/${otroCredito.body.id}`)
      .send({
        concepto: "FACTURA UNICA 2026",
        nombreCliente: "Taller Éxito",
      });
    expect(duplicadoAlEditar.status).toBe(200);

    const persistido = await request(app).get(`/api/creditos/${otroCredito.body.id}`);
    expect(persistido.body.concepto).toBe("FACTURA UNICA 2026");
  });

  it("permite guardar dos facturas simultáneas con la misma referencia", async () => {
    const hoy = new Date().toISOString().slice(0, 10);
    const concepto = `FACTURA-CONCURRENTE-${Date.now()}`;
    const crear = () => request(app)
      .post("/api/creditos")
      .send({
        tipo: "credito",
        concepto,
        fechaFactura: hoy,
        nombreCliente: "Taller Concurrente",
        valorCredito: 10,
        lineas: [{
          productoNombre: "Producto concurrente",
          cantidad: 1,
          precioVenta: 10,
          precioCompra: 0,
        }],
      });

    const respuestas = await Promise.all([crear(), crear()]);
    const creados = respuestas.filter((respuesta) => respuesta.status === 201);
    creditosCreados.push(...creados.map((respuesta) => respuesta.body.id as number));

    expect(creados).toHaveLength(2);
  });

  it("serializa el reordenamiento y la reconstrucción de ventas de un crédito por fecha", async () => {
    const fecha = new Date().toISOString().slice(0, 10);
    const crearCreditoConAbono = async (sufijo: string) => {
      const creado = await request(app)
        .post("/api/creditos")
        .send({
          tipo: "credito",
          concepto: `TEST-ORDEN-BLOQUEO-${sufijo}-${crypto.randomUUID()}`,
          fechaFactura: fecha,
          nombreCliente: `Cliente Test Orden ${sufijo}`,
          valorCredito: 100,
          valorAbonado: 25,
          abonoInicialFecha: fecha,
          abonoInicialVentaFecha: fecha,
          lineas: [
            {
              productoNombre: `Producto Test Orden ${sufijo}`,
              cantidad: 1,
              precioVenta: 50,
              precioCompra: 0,
              valorAbonado: 25,
            },
            {
              productoNombre: `Producto Pendiente Test Orden ${sufijo}`,
              cantidad: 1,
              precioVenta: 50,
              precioCompra: 0,
              valorAbonado: 0,
            },
          ],
        });

      expect(creado.status).toBe(201);
      creditosCreados.push(creado.body.id as number);
      const ventaId = creado.body._syncVentasGeneradas?.[0]?.id as number | undefined;
      expect(ventaId).toBeTypeOf("number");
      return {
        id: creado.body.id as number,
        lineas: creado.body.lineas as Array<Record<string, unknown>>,
        ventaId: ventaId!,
      };
    };

    const creditoA = await crearCreditoConAbono("A");
    const creditoB = await crearCreditoConAbono("B");
    const ventaIds = [creditoA.ventaId, creditoB.ventaId];
    const leerOrden = async () => {
      const resultado = await pool.query<{ id: number }>(
        `SELECT id
           FROM ventas_diarias
          WHERE id = ANY($1::int[])
          ORDER BY orden, id`,
        [ventaIds],
      );
      return resultado.rows.map((fila) => fila.id);
    };
    const operarReordenamiento = (ids: number[], operationId: string) =>
      request(app)
        .put("/api/ventas/reordenar")
        .set("x-operation-id", operationId)
        .send({ ids, fecha });

    const reordenamientoInicialId = crypto.randomUUID();
    operacionesCreadas.push(reordenamientoInicialId);
    const reordenamientoInicial = await operarReordenamiento(
      [creditoB.ventaId, creditoA.ventaId],
      reordenamientoInicialId,
    );
    expect(reordenamientoInicial.status).toBe(200);
    expect(await leerOrden()).toEqual([creditoB.ventaId, creditoA.ventaId]);

    const bloqueoReordenamiento = await pool.connect();
    let solicitudReordenamiento: Promise<{ status: number }>;
    let falloReordenamiento: unknown;
    await bloqueoReordenamiento.query("BEGIN");
    try {
      await bloqueoReordenamiento.query(
        "SELECT pg_advisory_xact_lock(hashtext($1))",
        [claveBloqueoOrdenVentas(fecha)],
      );
      const operationId = crypto.randomUUID();
      operacionesCreadas.push(operationId);
      solicitudReordenamiento = Promise.resolve(
        operarReordenamiento(
          [creditoA.ventaId, creditoB.ventaId],
          operationId,
        ),
      );
      await esperarBloqueoAdvisory();
      await bloqueoReordenamiento.query("COMMIT");
    } catch (error) {
      falloReordenamiento = error;
      await bloqueoReordenamiento.query("ROLLBACK");
    } finally {
      bloqueoReordenamiento.release();
    }
    const respuestaReordenamiento = await solicitudReordenamiento!;
    if (falloReordenamiento) throw falloReordenamiento;
    expect(respuestaReordenamiento.status).toBe(200);

    const bloqueoGlobal = await pool.connect();
    let solicitudSinFecha: Promise<{ status: number }>;
    let falloSinFecha: unknown;
    await bloqueoGlobal.query("BEGIN");
    try {
      await bloqueoGlobal.query(
        "SELECT pg_advisory_xact_lock_shared(hashtext($1))",
        [claveBloqueoGlobalOrdenVentas()],
      );
      const operationId = crypto.randomUUID();
      operacionesCreadas.push(operationId);
      solicitudSinFecha = Promise.resolve(
        request(app)
          .put("/api/ventas/reordenar")
          .set("x-operation-id", operationId)
          .send({ ids: [creditoB.ventaId, creditoA.ventaId] }),
      );
      await esperarBloqueoAdvisory();
      await bloqueoGlobal.query("COMMIT");
    } catch (error) {
      falloSinFecha = error;
      await bloqueoGlobal.query("ROLLBACK");
    } finally {
      bloqueoGlobal.release();
    }
    const respuestaSinFecha = await solicitudSinFecha!;
    if (falloSinFecha) throw falloSinFecha;
    expect(respuestaSinFecha.status).toBe(200);

    const bloqueoEdicion = await pool.connect();
    let solicitudEdicion: Promise<{ status: number }>;
    let falloEdicion: unknown;
    await bloqueoEdicion.query("BEGIN");
    try {
      await bloqueoEdicion.query(
        "SELECT pg_advisory_xact_lock_shared(hashtext($1))",
        [claveBloqueoGlobalOrdenVentas()],
      );
      await bloqueoEdicion.query(
        "SELECT pg_advisory_xact_lock(hashtext($1))",
        [claveBloqueoOrdenVentas(fecha)],
      );
      const operationId = crypto.randomUUID();
      operacionesCreadas.push(operationId);
      solicitudEdicion = Promise.resolve(
        request(app)
          .put(`/api/creditos/${creditoA.id}`)
          .set("x-operation-id", operationId)
          .send({
            lineas: creditoA.lineas.map((linea, index) => ({
              ...linea,
              ...(index === 1
                ? { productoNombre: `${String(linea.productoNombre)} actualizado` }
                : {}),
            })),
          }),
      );
      await esperarBloqueoAdvisory();
      await bloqueoEdicion.query(
        `UPDATE ventas_diarias
            SET orden = CASE WHEN id = $1 THEN 1 ELSE 2 END
          WHERE id = ANY($2::int[])`,
        [creditoB.ventaId, ventaIds],
      );
      await bloqueoEdicion.query("COMMIT");
    } catch (error) {
      falloEdicion = error;
      await bloqueoEdicion.query("ROLLBACK");
    } finally {
      bloqueoEdicion.release();
    }
    const respuestaEdicion = await solicitudEdicion!;
    if (falloEdicion) throw falloEdicion;
    expect(respuestaEdicion.status).toBe(200);
    expect(await leerOrden()).toEqual([creditoB.ventaId, creditoA.ventaId]);
  });

  it("serializa pagos concurrentes para no abonar por encima del total", async () => {
    const creado = await request(app)
      .post("/api/creditos")
      .send({
        tipo: "nosdebe",
        fechaFactura: new Date().toISOString().slice(0, 10),
        nombreCliente: "Cliente Test Pagos Simultáneos",
        valorCredito: 100,
        lineas: [
          {
            productoNombre: "Servicio con pagos simultáneos",
            cantidad: 1,
            precioVenta: 100,
            precioCompra: 0,
          },
        ],
      });

    expect(creado.status).toBe(201);
    creditosCreados.push(creado.body.id as number);
    const lineaId = creado.body.lineas[0].id as number;
    const registrarPago = () =>
      request(app)
        .post(`/api/creditos/${creado.body.id}/abono`)
        .send({ valor: 60, lineas: [{ lineaId, valor: 60 }] });

    const respuestas = await Promise.all([registrarPago(), registrarPago()]);
    expect(respuestas.filter((respuesta) => respuesta.status === 200)).toHaveLength(1);
    expect(respuestas.filter((respuesta) => respuesta.status !== 200)).toHaveLength(1);

    const persistido = await request(app).get(`/api/creditos/${creado.body.id}`);
    expect(persistido.body.valorAbonado).toBe(60);
  });

  it("conserva el orden de Ventas Diarias al editar las líneas de un registro Nos Debe", async () => {
    const fecha = new Date().toISOString().slice(0, 10);
    const crearNosDebeConAbono = async (sufijo: string) => {
      const creado = await request(app)
        .post("/api/creditos")
        .send({
          tipo: "nosdebe",
          fechaFactura: fecha,
          nombreCliente: `Cliente Test Orden Nos Debe ${sufijo}`,
          valorCredito: 200,
          valorAbonado: 25,
          abonoInicialFecha: fecha,
          abonoInicialVentaFecha: fecha,
          lineas: [
            {
              productoNombre: `Producto pagado ${sufijo}`,
              cantidad: 1,
              precioVenta: 100,
              precioCompra: 0,
              valorAbonado: 25,
            },
            {
              productoNombre: `Producto pendiente ${sufijo}`,
              cantidad: 1,
              precioVenta: 100,
              precioCompra: 0,
              valorAbonado: 0,
            },
          ],
        });

      expect(creado.status).toBe(201);
      creditosCreados.push(creado.body.id as number);
      const ventaId = creado.body._syncVentasGeneradas?.[0]?.id as number | undefined;
      expect(ventaId).toBeTypeOf("number");
      return {
        id: creado.body.id as number,
        lineas: creado.body.lineas as Array<{
          id: number;
          productoId: number | null;
          productoCodigo: string | null;
          productoMarca: string | null;
          cantidad: number;
          productoNombre: string;
          precioVenta: number;
          precioCompra: number;
          valorAbonado: number;
        }>,
        ventaId: ventaId!,
      };
    };

    const nosDebeA = await crearNosDebeConAbono("A");
    const nosDebeB = await crearNosDebeConAbono("B");
    const ventaIds = [nosDebeA.ventaId, nosDebeB.ventaId];
    const leerOrden = async () => {
      const resultado = await pool.query<{ id: number }>(
        `SELECT id
           FROM ventas_diarias
          WHERE id = ANY($1::int[])
          ORDER BY orden, id`,
        [ventaIds],
      );
      return resultado.rows.map((fila) => fila.id);
    };

    const operationId = crypto.randomUUID();
    operacionesCreadas.push(operationId);
    const reordenamiento = await request(app)
      .put("/api/ventas/reordenar")
      .set("x-operation-id", operationId)
      .send({ ids: [nosDebeB.ventaId, nosDebeA.ventaId], fecha });
    expect(reordenamiento.status).toBe(200);
    expect(await leerOrden()).toEqual([nosDebeB.ventaId, nosDebeA.ventaId]);

    const lineasEditadas = nosDebeA.lineas.map((linea, index) => ({
      ...linea,
      ...(index === 1 ? { precioVenta: 101 } : {}),
    }));
    const edicion = await request(app)
      .put(`/api/creditos/${nosDebeA.id}`)
      .send({ valorCredito: 201, lineas: lineasEditadas });

    expect(edicion.status).toBe(200);
    expect(await leerOrden()).toEqual([nosDebeB.ventaId, nosDebeA.ventaId]);
  });
});
