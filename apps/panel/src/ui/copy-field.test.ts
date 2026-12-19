// O botão de copiar só diz "copiado" quando a escrita na área de transferência deu certo (#728). Sem
// contexto seguro (painel por http sem domínio) o navegador não oferece a área de transferência, e a
// escrita também pode ser recusada: nos dois casos a resposta é copiar à mão.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/common";
import es from "../i18n/es/common";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/common";
import { CopyField, copyText } from "./copy-field";

const LOCALES = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;

describe("copyText", () => {
  it("sem área de transferência (fora de contexto seguro) não diz que copiou", async () => {
    expect(await copyText("https://exemplo.test/convite", undefined)).toBe("manual");
  });

  it("escrita recusada, ou que quebra antes de começar, não diz que copiou", async () => {
    expect(await copyText("x", { writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) })).toBe("manual");
    expect(
      await copyText("x", {
        writeText: () => {
          throw new TypeError("clipboard indisponível");
        },
      }),
    ).toBe("manual");
  });

  it("só diz que copiou depois que a escrita terminou, com o valor inteiro", async () => {
    const written: string[] = [];
    const outcome = await copyText("dvm_valor-de-exemplo", { writeText: async (value) => void written.push(value) });
    expect(outcome).toBe("copied");
    expect(written).toEqual(["dvm_valor-de-exemplo"]);
  });
});

describe("CopyField", () => {
  it("mostra o valor e o botão, e nenhuma frase de resultado antes do clique, nos três idiomas", () => {
    for (const [locale, dict] of LOCALES) {
      const html = renderToStaticMarkup(
        createElement(LocaleProvider, { locale, children: createElement(CopyField, { label: "Link", value: "https://exemplo.test/convite", copy: "Copiar", copied: "Copiado." }) }),
      );
      expect(html).toContain('value="https://exemplo.test/convite"');
      expect(html).toContain("readOnly");
      expect(html).not.toContain('role="status"');
      expect(html).not.toContain(dict.copyManual);
      expect(dict.copyManual.length).toBeGreaterThan(0);
    }
  });
});
