import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL no está configurada.");
}

const target = new URL(databaseUrl);
const hostsLocales = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const nombreBase = decodeURIComponent(target.pathname.replace(/^\/+/, ""));
const destinoAiven = target.hostname.toLowerCase().endsWith(".aivencloud.com");
const destinoLocal =
  hostsLocales.has(target.hostname) &&
  /^investillo(?:_[a-z0-9_]+)?$/i.test(nombreBase);
if (!destinoAiven && !destinoLocal) {
  throw new Error(
    "Se detuvo: el destino debe ser Aiven o una base local investillo.",
  );
}

const { Client } = pg;
const client = new Client({ connectionString: databaseUrl });

try {
  await client.connect();
  const {
    rows: [database],
  } = await client.query(`
    SELECT
      current_setting('transaction_read_only') AS read_only,
      to_regclass('public.trabajadores') IS NOT NULL AS trabajadores_exists,
      to_regclass('public.eventos_sincronizacion') IS NOT NULL AS eventos_exists,
      to_regclass('public.operaciones_sincronizadas') IS NOT NULL AS operaciones_exists,
      to_regclass('public.base_sincronizacion') IS NOT NULL AS base_exists
  `);
  if (database.read_only !== "off") {
    throw new Error("Se detuvo: la conexión está en modo solo lectura.");
  }
  if (
    !database.trabajadores_exists ||
    !database.eventos_exists ||
    !database.operaciones_exists ||
    !database.base_exists
  ) {
    throw new Error(
      "Se detuvo: faltan tablas requeridas para retirar el seguimiento de seguro.",
    );
  }

  const migration = await readFile(
    join(
      process.cwd(),
      "migrations",
      "20261215_eliminar_seguimiento_seguro.sql",
    ),
    "utf8",
  );
  await client.query(migration);

  const {
    rows: [verification],
  } = await client.query(`
    SELECT
      to_regclass('public.pagos_seguro') IS NULL AS pagos_removed,
      NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'trabajadores'
          AND column_name IN ('total_seguro_descontado', 'fecha_proximo_pago_seguro')
      ) AS columns_removed,
      NOT EXISTS (
        SELECT 1 FROM public.eventos_sincronizacion
        WHERE entidad = 'pago_seguro' OR endpoint LIKE '%/pagos-seguro%'
      ) AS events_removed,
      NOT EXISTS (
        SELECT 1 FROM public.operaciones_sincronizadas
        WHERE tipo = 'pago_seguro'
      ) AS operations_removed,
      NOT EXISTS (
        SELECT 1 FROM public.base_sincronizacion
        WHERE tabla = 'pagos_seguro'
      ) AS snapshot_removed
  `);
  if (
    !verification.pagos_removed ||
    !verification.columns_removed ||
    !verification.events_removed ||
    !verification.operations_removed ||
    !verification.snapshot_removed
  ) {
    throw new Error(
      "La verificación posterior no confirmó la eliminación completa del seguimiento.",
    );
  }

  console.log(
    `Seguimiento del seguro eliminado en ${destinoAiven ? "Aiven" : "la base local"}; aplica_seguro y los cierres diarios se conservaron.`,
  );
} finally {
  await client.end();
}
