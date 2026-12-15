BEGIN;

DELETE FROM public.eventos_sincronizacion
WHERE entidad = 'pago_seguro'
   OR endpoint LIKE '%/pagos-seguro%';

DELETE FROM public.operaciones_sincronizadas
WHERE tipo = 'pago_seguro';

DELETE FROM public.base_sincronizacion
WHERE tabla = 'pagos_seguro';

DROP TABLE IF EXISTS public.pagos_seguro;

ALTER TABLE public.trabajadores
  DROP COLUMN IF EXISTS total_seguro_descontado,
  DROP COLUMN IF EXISTS fecha_proximo_pago_seguro;

COMMIT;
