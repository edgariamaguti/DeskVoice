"use client";

import { Check, Copy } from "@phosphor-icons/react";
import { useRef, useState, type ReactNode } from "react";
import en from "../i18n/en/common";
import es from "../i18n/es/common";
import ptBR from "../i18n/pt-BR/common";
import { useDict } from "../i18n/provider";
import { Button, Field, TextInput } from "./kit";

export type CopyOutcome = "copied" | "manual";

/**
 * Escreve na área de transferência e diz se escreveu. Fora de contexto seguro (o painel por http sem
 * domínio, fora do `localhost`) o navegador não oferece `navigator.clipboard`, e a escrita também
 * pode ser recusada. Nos dois casos a resposta é "manual": nunca "copiado" sem a escrita ter dado certo.
 */
export async function copyText(value: string, clipboard: Pick<Clipboard, "writeText"> | undefined): Promise<CopyOutcome> {
  if (!clipboard) return "manual";
  try {
    await clipboard.writeText(value);
    return "copied";
  } catch {
    return "manual";
  }
}

/**
 * Um valor que a pessoa leva para fora do painel (link, token): o campo, o botão de copiar e a frase
 * do resultado. Quando a cópia não acontece, o valor fica selecionado no campo e a frase diz para
 * copiar à mão (#728). `children` são os botões que ficam ao lado do de copiar.
 */
export function CopyField({ label, hint, value, copy, copied, children }: { label: string; hint?: ReactNode; value: string; copy: string; copied: string; children?: ReactNode }) {
  const manual = useDict(ptBR, en, es).copyManual;
  const input = useRef<HTMLInputElement>(null);
  // O resultado vale só para o valor copiado: um valor novo no mesmo lugar começa sem frase.
  const [result, setResult] = useState<{ value: string; outcome: CopyOutcome } | null>(null);
  const outcome = result?.value === value ? result.outcome : null;
  const run = (): void => {
    void copyText(value, navigator.clipboard).then((next) => {
      setResult({ value, outcome: next });
      if (next === "manual") {
        input.current?.focus();
        input.current?.select();
      }
    });
  };
  return (
    <div className="grid gap-3">
      <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
        <Field label={label}>
          <TextInput ref={input} mono readOnly value={value} onFocus={(event) => event.target.select()} />
        </Field>
        <Button variant="primary" icon={outcome === "copied" ? <Check size={18} weight="bold" aria-hidden /> : <Copy size={18} weight="duotone" aria-hidden />} onClick={run}>
          {copy}
        </Button>
        {children}
      </div>
      {hint ? <p className="text-[0.87rem] text-muted">{hint}</p> : null}
      {outcome === "copied" ? (
        <p role="status" className="text-ok">
          {copied}
        </p>
      ) : null}
      {outcome === "manual" ? (
        <p role="status" className="text-warn">
          {manual}
        </p>
      ) : null}
    </div>
  );
}
