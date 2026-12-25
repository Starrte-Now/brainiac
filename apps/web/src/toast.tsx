import { WarningCircle } from "@phosphor-icons/react";
import {
  createToaster,
  Toast,
  ToastAction,
  ToastDescription,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/react/toast";

const toaster = createToaster();

interface Extra {
  readonly duration?: number;
  readonly description?: string;
  readonly action?: { readonly label: string; readonly onClick: () => void };
}

const say =
  (type: "success" | "error") =>
  (title: string, { action, ...extra }: Extra = {}) =>
    void toaster[type](title, {
      ...extra,
      ...(action && { action: { label: action.label, onAction: () => action.onClick() } }),
    });

/** A word about something that just happened. It leaves by itself. */
export const toast = { success: say("success"), error: say("error"), clear: () => toaster.dismiss() };

export const Toasts = () => (
  <ToastRegion toaster={toaster} side="top" align="center" className="toasts">
    {({ type }) => (
      <Toast className="toast">
        {type === "error" ? (
          <WarningCircle size={20} weight="fill" aria-hidden />
        ) : (
          <svg className="drawn-check" viewBox="0 0 16 16" aria-hidden>
            <path d="M3 8.5l3.2 3L13 4.5" />
          </svg>
        )}
        <span>
          <ToastTitle />
          <ToastDescription />
        </span>
        <ToastAction />
      </Toast>
    )}
  </ToastRegion>
);
