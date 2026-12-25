import { CheckCircle, WarningCircle } from "@phosphor-icons/react";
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
export const toast = { success: say("success"), error: say("error") };

export const Toasts = () => (
  <ToastRegion toaster={toaster} side="top" align="center" className="toasts">
    {({ type }) => (
      <Toast className="toast">
        {type === "error" ? (
          <WarningCircle size={20} weight="fill" aria-hidden />
        ) : (
          <CheckCircle size={20} weight="fill" aria-hidden />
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
