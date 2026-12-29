import { tr } from '../../lib/language.ts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { X } from "lucide-react";

type Variant = "info" | "ok" | "err";
interface ToastAction {
  label: string;
  onClick: () => void;
  duration?: number;
}
interface ToastItem {
  id: number;
  message: string;
  variant: Variant;
  action?: ToastAction;
  leaving?: boolean;
}
type Toast = (message: string, variant?: Variant, action?: ToastAction) => void;
const ToastCtx = createContext<{ toast: Toast }>({ toast: () => {} });
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>()),
    sequence = useRef(0);
  const dismiss = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    const remove = () => {
      timers.current.delete(id);
      setItems(q => q.filter(t => t.id !== id));
    };
    if (document.documentElement.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches) { remove(); return; }
    setItems(q => q.map(t => t.id === id ? { ...t, leaving: true } : t));
    timers.current.set(id, setTimeout(remove, 160));
  }, []);
  const toast: Toast = useCallback(
    (message, variant = "info", action) => {
      if (timers.current.size >= 4) {
        const oldest = timers.current.keys().next().value!;
        clearTimeout(timers.current.get(oldest));
        timers.current.delete(oldest);
        setItems(q => q.filter(t => t.id !== oldest));
      }
      const id = ++sequence.current;
      setItems((q) => [...q, { id, message, variant, action }]);
      timers.current.set(
        id,
        setTimeout(
          () => dismiss(id),
          action?.duration ?? (action ? 5000 : 3200),
        ),
      );
    },
    [dismiss],
  );
  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
      timers.current.clear();
    },
    [],
  );
  const value = useMemo(() => ({ toast }), [toast]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-relevant="additions"
        className="pointer-events-none fixed bottom-10 left-1/2 z-[100] flex w-max max-w-[94vw] -translate-x-1/2 flex-col gap-2"
      >
        {items.map((t) => (
          <div role={t.variant === 'err' ? 'alert' : 'status'} className={"ns-frosted pointer-events-auto flex items-center gap-2 rounded-float border border-border-seam px-4 py-2 text-label shadow-pop " + (t.variant === 'err' ? 'text-signal' : t.variant === 'ok' ? 'text-ok' : 'text-text-1')} data-variant={t.variant} data-leaving={t.leaving || undefined} key={t.id}>
            <span>{t.message}</span>
            {t.action && (
              <button
                disabled={t.leaving}
                onClick={() => {
                  dismiss(t.id);
                  t.action?.onClick();
                }}
              >
                {t.action.label}
              </button>
            )}
            <button disabled={t.leaving} aria-label={tr("关闭提示")} onClick={() => dismiss(t.id)}>
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
