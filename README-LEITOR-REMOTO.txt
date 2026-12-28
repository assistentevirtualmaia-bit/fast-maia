# FAST MAIA · leitor remoto

Este Worker encaminha códigos de etiquetas entre um celular e o PC. Ele não recebe planilha, nome, endereço, conteúdo, entregador ou estado do pedido. O único dado de operação encaminhado é o código JMS, em uma sessão efêmera com token aleatório de 192 bits, limite de uma conexão por papel e expiração de 10 minutos.

## Publicar no Cloudflare Workers

1. Crie ou entre em uma conta Cloudflare. O plano gratuito atende o volume esperado de uma operação pequena.
2. Instale Node.js em um computador administrativo, baixe os arquivos do repositório para uma pasta local e abra um terminal nessa pasta.
3. Execute `npx wrangler login` e depois `npx wrangler deploy --config fast-maia-reader-wrangler.toml`. O comando cria o Worker e a Durable Object `PairRoom`.
4. Copie o endereço HTTPS `https://fast-maia-reader-relay.<seu-subdominio>.workers.dev` exibido ao final.
5. No FAST MAIA publicado, abra **Ajustes → Leitor remoto**, cole esse endereço e salve no computador que ficará aberto durante a operação.
6. Abra **Backlog → Conectar celular**, leia o QR pelo celular e autorize a câmera. A sessão vale por 10 minutos; gere outro QR quando expirar.

O QR encaminha o celular ao FAST MAIA pelo endereço publicado e inclui o token de sessão. O telefone abre a câmera apenas depois de tocar em **Ativar câmera traseira**. O PC recebe cada código e seleciona o pedido correspondente; a bipagem e a atualização oficial continuam no JMS.

## Segurança e limites

- O Worker libera criação de sessão somente para a origem publicada do FAST MAIA.
- O token aleatório é usado como credencial de pareamento. Qualquer pessoa que obtenha o QR durante a validade pode entrar na sessão; não compartilhe a tela de pareamento.
- O Worker guarda apenas o horário de expiração no armazenamento temporário da sessão e não grava códigos recebidos.
- A sessão aceita um PC e um celular. Trocar um aparelho substitui a conexão anterior com o mesmo papel.
- Se a organização bloquear Cloudflare Workers, câmera ou conexões WebSocket, o pareamento não funciona nessa rede.
