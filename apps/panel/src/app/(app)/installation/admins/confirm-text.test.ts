import { describe, expect, it } from "vitest";
import en from "../../../../i18n/en/installation";
import es from "../../../../i18n/es/installation";
import ptBR from "../../../../i18n/pt-BR/installation";

// O campo de confirmar pede a organização que você espera, não o nome que o cartão mostra: quem
// digita a esperada e ela não confere recebe a recusa com a origem verdadeira.
describe("o texto do campo de confirmar a organização", () => {
  it("pede a organização em que a pessoa trabalha e manda cancelar se o cartão mostra outra, nos três idiomas", () => {
    expect(ptBR.admins.confirmLabel).toBe("Digite o nome da organização em que essa pessoa trabalha (a que você espera)");
    expect(ptBR.admins.confirmHint).toBe("Se o nome acima não é essa organização, cancele.");
    expect(en.admins.confirmLabel).toBe("Type the name of the organization this person works at (the one you expect)");
    expect(en.admins.confirmHint).toBe("If the name above is not that organization, cancel.");
    expect(es.admins.confirmLabel).toBe("Escribe el nombre de la organización en la que trabaja esta persona (la que esperas)");
    expect(es.admins.confirmHint).toBe("Si el nombre de arriba no es esa organización, cancela.");
  });
});
