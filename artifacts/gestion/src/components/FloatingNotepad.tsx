import { useState, useEffect, useRef } from "react";
import { StickyNote, Minus, Trash2 } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { getGetNotasQueryKey, useGetNotas, useGuardarNotas } from "@workspace/api-client-react";

export function FloatingNotepad({ topbar, requestsEnabled = true }: { topbar?: boolean; requestsEnabled?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const [content, setContent] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: notas } = useGetNotas({ query: { queryKey: getGetNotasQueryKey(), enabled: isOpen && requestsEnabled } });
  const guardarMutation = useGuardarNotas();

  useEffect(() => {
    const closeWhenOtherPanelOpens = (event: Event) => {
      if ((event as CustomEvent<string>).detail === "price") setIsOpen(false);
    };
    window.addEventListener("floating-panel-open", closeWhenOtherPanelOpens);
    return () => window.removeEventListener("floating-panel-open", closeWhenOtherPanelOpens);
  }, []);

  useEffect(() => {
    if (notas?.contenido) setContent(notas.contenido);
  }, [notas]);

  const handleSave = () => {
    guardarMutation.mutate({ data: { contenido: content } });
  };

  const handleClear = () => {
    setContent("");
    guardarMutation.mutate({ data: { contenido: "" } });
  };

  const panel = (
    <motion.div
      initial={{ opacity: 0, y: topbar ? -10 : 20, scale: 0.9 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: topbar ? -10 : 20, scale: 0.9 }}
      className={
        topbar
          ? "absolute right-0 top-full mt-2 w-96 max-w-[calc(100vw-2rem)] bg-card border border-border shadow-2xl rounded-2xl overflow-hidden flex flex-col z-50 max-sm:fixed max-sm:left-2 max-sm:right-2 max-sm:top-16 max-sm:mt-0 max-sm:w-auto max-sm:max-w-none max-sm:max-h-[calc(100dvh-5rem)] max-sm:z-[100]"
          : "mb-4 w-96 max-w-[calc(100vw-2rem)] bg-card border border-border shadow-2xl rounded-2xl overflow-hidden flex flex-col"
      }
      style={{ fontSize: "16.5px" }}
    >
      <div className="bg-muted px-4 py-3 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2 text-foreground font-medium">
          <StickyNote className="w-4 h-4 text-primary" />
          Notas Rápidas
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={handleClear}
            className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors"
            title="Borrar Todo"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => setIsOpen(false)}
            className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-background rounded-md transition-colors"
            title="Minimizar"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>
      </div>
      <textarea
        ref={textareaRef}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onBlur={handleSave}
        placeholder="Anota cosas pendientes aquí..."
        className="w-full h-80 p-4 bg-card text-foreground resize-none focus:outline-none placeholder:text-muted-foreground/40 text-base font-semibold leading-relaxed tracking-wide max-sm:h-[min(50dvh,24rem)] max-sm:min-h-0"
        style={{ color: "hsl(var(--foreground))", caretColor: "hsl(var(--primary))" }}
      />
    </motion.div>
  );

  if (topbar) {
    return (
      <div className="relative">
        <button
          onClick={() => {
            const nextOpen = !isOpen;
            if (nextOpen) window.dispatchEvent(new CustomEvent("floating-panel-open", { detail: "notes" }));
            setIsOpen(nextOpen);
          }}
          aria-label="Notas rápidas"
          className="relative flex flex-col items-center justify-center gap-1 w-[50px] h-[59px] lg:w-[67px] lg:h-[67px] rounded-xl hover:bg-muted transition-colors cursor-pointer shrink-0"
        >
          <StickyNote className="w-5 h-5 lg:w-6 lg:h-6 text-muted-foreground hover:text-foreground transition-colors" />
          <span className="text-[10px] lg:text-[11px] text-muted-foreground leading-none">Notas</span>
        </button>
        <AnimatePresence>{isOpen && panel}</AnimatePresence>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end">
      <AnimatePresence>{isOpen && panel}</AnimatePresence>
      <div className="relative group/note">
        <button
          onClick={() => {
            const nextOpen = !isOpen;
            if (nextOpen) window.dispatchEvent(new CustomEvent("floating-panel-open", { detail: "notes" }));
            setIsOpen(nextOpen);
          }}
          className="w-14 h-14 bg-primary text-primary-foreground rounded-full shadow-xl flex items-center justify-center hover:scale-105 hover:shadow-primary/25 transition-all duration-200 active:scale-95"
          aria-label="Notas rápidas"
        >
          <StickyNote className="w-6 h-6" />
        </button>
        <span className="absolute right-16 top-1/2 -translate-y-1/2 bg-card border border-border text-foreground text-xs font-medium px-2.5 py-1 rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover/note:opacity-100 transition-opacity pointer-events-none">
          Notas Rápidas
        </span>
      </div>
    </div>
  );
}
