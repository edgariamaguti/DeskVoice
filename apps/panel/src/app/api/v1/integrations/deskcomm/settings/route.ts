import { handle } from "../../../../../../server/context";
import { saveDeskcommSettings, settingsBody } from "../../../../../../server/integration-keys";

/** O agente que liga e a regra do consentimento da integração. Sem os três, todo pedido é recusado. */
export const PUT = handle({ configure: true, support: false, body: settingsBody }, ({ q, deps, session, body }) => saveDeskcommSettings(q, deps, session, body));
