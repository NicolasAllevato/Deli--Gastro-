"use client";

import { useState } from "react";
import type { ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Field } from "./Field";

type PasswordFieldProps = Omit<Extract<ComponentProps<typeof Field>, { as?: "input" }>, "type" | "action" | "icon">;

export function PasswordField(props: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;

  return (
    <Field
      {...props}
      type={visible ? "text" : "password"}
      // Visible es type=text: sin esto el teclado del celular capitaliza o corrige la contraseña.
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      action={
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
          aria-pressed={visible}
          className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-xl text-gray-500 hover:text-gray-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/60"
        >
          <Icon className="h-5 w-5" aria-hidden="true" />
        </button>
      }
    />
  );
}
