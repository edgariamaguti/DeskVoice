import type { DeskcommIntegrationDictionary } from "../pt-BR/deskcomm-integration";

const deskcommIntegration: DeskcommIntegrationDictionary = {
  title: "Call requests from DeskcommCRM",
  lead: "A DeskcommCRM automation can ask the agent to call someone who has just filled in a form. This key is the secret that signs each request. An accepted request becomes a call right away, always through the outbound call check: calling hours, do-not-call list and caps.",
  none: "No key created.",
  create: "Create key",
  rotate: "Replace key",
  disable: "Turn off",
  enabled: "On",
  disabled: "Off",
  createdAt: "Created on {at}",
  rotatedAt: "Replaced on {at}",
  address: "Automation address",
  addressHint: "Paste this address into the \"call webhook\" action of the CRM automation.",
  notPublic: "The panel is not on an https address. The CRM has to reach this address over the internet, with https, for requests to arrive.",
  secret: "Secret",
  secretOnce: "Copy it now and paste it as the automation secret in the CRM. It is not shown again: if you lose it, replace the key.",
  rotateConfirm: "Replacing the key invalidates the previous one at once. The CRM automation is refused until you paste the new secret into it.",
  rotateYes: "Replace now",
  disableConfirm: "Turning off refuses every request that arrives, even a correctly signed one. To turn it back on, replace the key.",
  disableYes: "Turn off now",
};

export default deskcommIntegration;
