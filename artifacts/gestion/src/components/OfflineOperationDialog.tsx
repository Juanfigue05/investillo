import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type OfflineNotice = { reason: string };

export function OfflineOperationDialog() {
  const [notice, setNotice] = useState<OfflineNotice | null>(null);

  useEffect(() => {
    const handleNotSaved = (event: Event) => {
      const { reason } = (
        event as CustomEvent<{ endpoint: string; reason: string }>
      ).detail;
      setNotice({ reason });
    };

    window.addEventListener("investillo:operacion-no-guardada", handleNotSaved);
    return () => {
      window.removeEventListener(
        "investillo:operacion-no-guardada",
        handleNotSaved,
      );
    };
  }, []);

  return (
    <AlertDialog
      open={notice !== null}
      onOpenChange={(open) => {
        if (!open) setNotice(null);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>No se pudo guardar</AlertDialogTitle>
          <AlertDialogDescription>{notice?.reason}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction>Cerrar</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
