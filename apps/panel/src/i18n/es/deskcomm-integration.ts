import type { DeskcommIntegrationDictionary } from "../pt-BR/deskcomm-integration";

const deskcommIntegration: DeskcommIntegrationDictionary = {
  title: "Pedidos de llamada de DeskcommCRM",
  lead: "Una automatización de DeskcommCRM puede pedir que el agente llame a quien acaba de completar un formulario. Esta clave es el secreto que firma cada pedido. El pedido aceptado se convierte en llamada de inmediato, siempre por la verificación de las llamadas salientes: horario, lista de no llamar y topes.",
  none: "Ninguna clave creada.",
  create: "Crear clave",
  rotate: "Cambiar clave",
  disable: "Desactivar",
  enabled: "Activa",
  disabled: "Desactivada",
  createdAt: "Creada el {at}",
  rotatedAt: "Cambiada el {at}",
  address: "Dirección de la automatización",
  addressHint: "Pegue esta dirección en la acción \"llamar webhook\" de la automatización del CRM.",
  notPublic: "El panel no está en una dirección https. El CRM tiene que alcanzar esta dirección por internet, con https, para que lleguen los pedidos.",
  secret: "Secreto",
  secretOnce: "Cópielo ahora y péguelo como secreto de la automatización en el CRM. No se muestra de nuevo: si lo pierde, cambie la clave.",
  rotateConfirm: "Cambiar la clave invalida la anterior de inmediato. La automatización del CRM es rechazada hasta que pegue el secreto nuevo en ella.",
  rotateYes: "Cambiar ahora",
  disableConfirm: "Desactivar rechaza todo pedido que llegue, aunque esté bien firmado. Para reactivarla, cambie la clave.",
  disableYes: "Desactivar ahora",
};

export default deskcommIntegration;
