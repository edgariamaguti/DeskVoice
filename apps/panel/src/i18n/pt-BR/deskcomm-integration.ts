// A chave do pedido de ligação que chega do DeskcommCRM, em Configurações → Integrações (registro
// 0023, fatia 2).
const deskcommIntegration = {
  title: "Pedidos de ligação do DeskcommCRM",
  lead: "Uma automação do DeskcommCRM pode pedir que o agente ligue para quem acabou de preencher um formulário. Esta chave é o segredo que assina cada pedido. O pedido aceito vira ligação na hora, sempre pela checagem das ligações de saída: horário, lista de não ligar e tetos.",
  none: "Nenhuma chave criada.",
  create: "Criar chave",
  rotate: "Trocar chave",
  disable: "Desligar",
  enabled: "Ligada",
  disabled: "Desligada",
  createdAt: "Criada em {at}",
  rotatedAt: "Trocada em {at}",
  address: "Endereço da automação",
  addressHint: "Cole este endereço na ação \"chamar webhook\" da automação do CRM.",
  notPublic: "O painel não está num endereço https. O CRM precisa alcançar este endereço pela internet, com https, para os pedidos chegarem.",
  secret: "Segredo",
  secretOnce: "Copie agora e cole como segredo da automação no CRM. Ele não aparece de novo: se perder, troque a chave.",
  rotateConfirm: "Trocar a chave invalida a anterior na hora. A automação do CRM recusa os pedidos até você colar o segredo novo nela.",
  rotateYes: "Trocar agora",
  disableConfirm: "Desligar recusa todo pedido que chegar, mesmo bem assinado. Para religar, troque a chave.",
  disableYes: "Desligar agora",
};

export default deskcommIntegration;
export type DeskcommIntegrationDictionary = typeof deskcommIntegration;
