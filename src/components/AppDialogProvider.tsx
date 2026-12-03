import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, HelpCircle, Info, X } from 'lucide-react';

export type DialogTone = 'info' | 'warning' | 'danger' | 'success';

export interface AlertDialogOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  tone?: DialogTone;
}

export interface ConfirmDialogOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: DialogTone;
}

export interface PromptDialogOptions {
  title?: string;
  message: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  inputType?: 'text' | 'password';
}

interface ActiveDialogState {
  kind: 'alert' | 'confirm' | 'prompt';
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: DialogTone;
  placeholder?: string;
  defaultValue?: string;
  inputType?: 'text' | 'password';
  resolve: (value: any) => void;
}

interface AppDialogContextValue {
  alert: (opts: string | AlertDialogOptions) => Promise<void>;
  confirm: (opts: string | ConfirmDialogOptions) => Promise<boolean>;
  prompt: (opts: string | PromptDialogOptions) => Promise<string | null>;
}

const AppDialogContext = createContext<AppDialogContextValue | null>(null);

// Imperative bridge so non-component code & event handlers can invoke the mounted in-app dialog
let imperativeBridge: AppDialogContextValue | null = null;

export function showAlert(opts: string | AlertDialogOptions): Promise<void> {
  if (imperativeBridge) {
    return imperativeBridge.alert(opts);
  }
  const msg = typeof opts === 'string' ? opts : opts.message;
  console.warn('[AppDialog] Provider not mounted yet for alert:', msg);
  return Promise.resolve();
}

export function showConfirm(opts: string | ConfirmDialogOptions): Promise<boolean> {
  if (imperativeBridge) {
    return imperativeBridge.confirm(opts);
  }
  const msg = typeof opts === 'string' ? opts : opts.message;
  console.warn('[AppDialog] Provider not mounted yet for confirm:', msg);
  return Promise.resolve(false);
}

export function showPrompt(opts: string | PromptDialogOptions): Promise<string | null> {
  if (imperativeBridge) {
    return imperativeBridge.prompt(opts);
  }
  const msg = typeof opts === 'string' ? opts : opts.message;
  console.warn('[AppDialog] Provider not mounted yet for prompt:', msg);
  return Promise.resolve(null);
}

export function useAppDialog(): AppDialogContextValue {
  const ctx = useContext(AppDialogContext);
  if (!ctx) {
    return {
      alert: showAlert,
      confirm: showConfirm,
      prompt: showPrompt,
    };
  }
  return ctx;
}

export function AppDialogProvider({ children }: { children: React.ReactNode }) {
  const queueRef = useRef<ActiveDialogState[]>([]);
  const [active, setActive] = useState<ActiveDialogState | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  const openNext = useCallback(() => {
    const next = queueRef.current.shift() || null;
    setActive(next);
    if (next?.kind === 'prompt') {
      setPromptValue(next.defaultValue || '');
    }
  }, []);

  const enqueue = useCallback((dialog: ActiveDialogState, initialInput = '') => {
    setActive((prev) => {
      if (!prev) {
        if (dialog.kind === 'prompt') {
          setPromptValue(initialInput);
        }
        return dialog;
      }
      queueRef.current.push(dialog);
      return prev;
    });
  }, []);

  const alert = useCallback(
    (opts: string | AlertDialogOptions): Promise<void> => {
      const normalized: AlertDialogOptions =
        typeof opts === 'string' ? { message: opts } : opts;
      return new Promise<void>((resolve) => {
        enqueue({
          kind: 'alert',
          title: normalized.title || 'แจ้งเตือน',
          message: normalized.message,
          confirmLabel: normalized.confirmLabel || 'ตกลง',
          cancelLabel: '',
          tone: normalized.tone || 'info',
          resolve,
        });
      });
    },
    [enqueue]
  );

  const confirm = useCallback(
    (opts: string | ConfirmDialogOptions): Promise<boolean> => {
      const normalized: ConfirmDialogOptions =
        typeof opts === 'string' ? { message: opts } : opts;
      return new Promise<boolean>((resolve) => {
        enqueue({
          kind: 'confirm',
          title: normalized.title || 'ยืนยันการทำรายการ',
          message: normalized.message,
          confirmLabel: normalized.confirmLabel || 'ยืนยัน',
          cancelLabel: normalized.cancelLabel || 'ยกเลิก',
          tone: normalized.tone || 'warning',
          resolve,
        });
      });
    },
    [enqueue]
  );

  const prompt = useCallback(
    (opts: string | PromptDialogOptions): Promise<string | null> => {
      const normalized: PromptDialogOptions =
        typeof opts === 'string' ? { message: opts } : opts;
      return new Promise<string | null>((resolve) => {
        enqueue(
          {
            kind: 'prompt',
            title: normalized.title || 'กรอกข้อมูล',
            message: normalized.message,
            placeholder: normalized.placeholder || '',
            defaultValue: normalized.defaultValue || '',
            inputType: normalized.inputType || 'text',
            confirmLabel: normalized.confirmLabel || 'ตกลง',
            cancelLabel: normalized.cancelLabel || 'ยกเลิก',
            tone: 'info',
            resolve,
          },
          normalized.defaultValue || ''
        );
      });
    },
    [enqueue]
  );

  const api: AppDialogContextValue = { alert, confirm, prompt };

  useEffect(() => {
    imperativeBridge = api;
    return () => {
      if (imperativeBridge === api) {
        imperativeBridge = null;
      }
    };
  });

  const handleClose = useCallback(
    (confirmed: boolean) => {
      if (!active) return;
      const current = active;
      if (current.kind === 'alert') {
        current.resolve(undefined);
      } else if (current.kind === 'confirm') {
        current.resolve(confirmed);
      } else {
        current.resolve(confirmed ? promptValue : null);
      }
      openNext();
    },
    [active, openNext, promptValue]
  );

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      if (active.kind === 'prompt') {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else {
        confirmBtnRef.current?.focus();
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose(false);
      } else if (e.key === 'Enter' && active.kind !== 'prompt') {
        e.preventDefault();
        handleClose(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, handleClose]);

  const toneStyles = (tone: DialogTone) => {
    switch (tone) {
      case 'danger':
        return {
          iconWrap: 'bg-rose-50 text-rose-600 border-rose-200',
          confirmBtn: 'bg-rose-600 hover:bg-rose-700 text-white',
          Icon: AlertCircle,
        };
      case 'warning':
        return {
          iconWrap: 'bg-amber-50 text-amber-600 border-amber-200',
          confirmBtn: 'bg-indigo-600 hover:bg-indigo-700 text-white',
          Icon: HelpCircle,
        };
      case 'success':
        return {
          iconWrap: 'bg-emerald-50 text-emerald-600 border-emerald-200',
          confirmBtn: 'bg-emerald-600 hover:bg-emerald-700 text-white',
          Icon: CheckCircle2,
        };
      default:
        return {
          iconWrap: 'bg-indigo-50 text-indigo-600 border-indigo-200',
          confirmBtn: 'bg-indigo-600 hover:bg-indigo-700 text-white',
          Icon: Info,
        };
    }
  };

  return (
    <AppDialogContext.Provider value={api}>
      {children}
      {active && (() => {
        const { iconWrap, confirmBtn, Icon } = toneStyles(active.tone);
        return (
          <div
            className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-xs"
            role="dialog"
            aria-modal="true"
            aria-labelledby="app-dialog-title"
            onClick={(e) => {
              if (e.target === e.currentTarget) handleClose(false);
            }}
          >
            <div className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="flex items-start gap-3.5 p-5 sm:p-6">
                <div
                  className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${iconWrap}`}
                >
                  <Icon size={20} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <h3
                      id="app-dialog-title"
                      className="text-base font-bold text-slate-900 leading-snug"
                    >
                      {active.title}
                    </h3>
                    <button
                      type="button"
                      onClick={() => handleClose(false)}
                      aria-label="ปิดหน้าต่าง"
                      className="p-1 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <p className="mt-1.5 text-sm text-slate-600 leading-relaxed whitespace-pre-line break-words">
                    {active.message}
                  </p>

                  {active.kind === 'prompt' && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleClose(true);
                      }}
                      className="mt-4"
                    >
                      <input
                        ref={inputRef}
                        type={active.inputType || 'text'}
                        value={promptValue}
                        onChange={(e) => setPromptValue(e.target.value)}
                        placeholder={active.placeholder || 'พิมพ์ข้อความที่นี่...'}
                        className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-slate-50 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:bg-white transition-all"
                      />
                    </form>
                  )}
                </div>
              </div>

              <div className="px-5 sm:px-6 py-3.5 bg-slate-50 border-t border-slate-200/80 flex items-center justify-end gap-2.5">
                {active.kind !== 'alert' && (
                  <button
                    type="button"
                    onClick={() => handleClose(false)}
                    className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                  >
                    {active.cancelLabel}
                  </button>
                )}
                <button
                  ref={confirmBtnRef}
                  type="button"
                  onClick={() => handleClose(true)}
                  className={`px-4 py-2 text-sm font-semibold rounded-xl shadow-xs transition-colors cursor-pointer ${confirmBtn}`}
                >
                  {active.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </AppDialogContext.Provider>
  );
}
