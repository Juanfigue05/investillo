BEGIN;

DO $$
BEGIN
  IF to_regclass('public.eventos_sincronizacion') IS NOT NULL THEN
    EXECUTE $query$
      DELETE FROM public.eventos_sincronizacion
      WHERE entidad = 'pago_seguro'
         OR endpoint LIKE '%/pagos-seguro%'
    $query$;
  END IF;

  IF to_regclass('public.operaciones_sincronizadas') IS NOT NULL THEN
    EXECUTE $query$
      DELETE FROM public.operaciones_sincronizadas
      WHERE tipo = 'pago_seguro'
    $query$;
  END IF;

  IF to_regclass('public.base_sincronizacion') IS NOT NULL THEN
    EXECUTE $query$
      DELETE FROM public.base_sincronizacion
      WHERE tabla = 'pagos_seguro'
    $query$;
  END IF;
END $$;

DROP TABLE IF EXISTS public.pagos_seguro;

ALTER TABLE public.trabajadores
  DROP COLUMN IF EXISTS total_seguro_descontado,
  DROP COLUMN IF EXISTS fecha_proximo_pago_seguro;

COMMIT;
