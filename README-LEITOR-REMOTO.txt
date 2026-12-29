FAST MAIA · leitor remoto pelo Google Apps Script

O FAST MAIA usa um Apps Script pequeno como ponte entre o telefone e o PC. Não exige Cloudflare, Node.js nem instalação no telefone. A ponte recebe apenas códigos JMS e mantém uma fila temporária por até 10 minutos. A planilha, nomes, endereços, conteúdo e status do pedido não passam por ela.

CONFIGURAÇÃO ÚNICA (na conta Google da operação)

1. Entre em https://script.google.com/ com a conta Google que ficará responsável pela ponte.
2. Crie um projeto novo. No arquivo Code.gs, substitua o conteúdo pelo arquivo fast-maia-apps-script.gs deste repositório. No editor, adicione um arquivo HTML com o nome Relay e cole nele o conteúdo de Relay.html deste repositório.
3. Salve. Clique em Implantar → Nova implantação → Aplicativo da web.
4. Em Executar como, selecione sua conta. Em Quem pode acessar, selecione Qualquer pessoa. Essa permissão é necessária para o telefone e o PC usarem o serviço sem login; o código JMS só pode ser lido com o token aleatório do QR e a sessão expira em 10 minutos.
5. Clique em Implantar, autorize o Apps Script quando o Google pedir e copie a URL que termina em /exec.
6. O FAST MAIA já está publicado em `https://assistentevirtualmaia-bit.github.io/fast-maia/`. Abra esse mesmo endereço no computador e no celular; abrir `index.html` do disco ou usar localhost não funciona para o pareamento remoto.
7. No FAST MAIA do PC, abra Configurações → Leitor remoto pelo Google, cole a URL /exec e salve.
8. Abra Backlog → Conectar celular, leia o QR pelo telefone e toque em Ativar câmera traseira.

COMO A PONTE FUNCIONA

- O computador cria um token aleatório e de uso temporário. O QR abre o FAST MAIA no celular com esse token.
- O telefone envia apenas o código JMS. O computador consulta a fila a cada 0,9 segundo, localiza o pedido no backlog já carregado e mostra o detalhe.
- A câmera abre somente depois do toque do operador e da permissão do navegador.
- Os códigos ficam em uma fila curta nas propriedades do projeto Apps Script, até o computador confirmar ou a sessão expirar. Uma nova sessão remove registros expirados.
- O FAST MAIA não altera a situação no sistema JMS. A bipagem oficial continua sendo feita no JMS.

LIMITES E SEGURANÇA

- A implantação do Google precisa permitir acesso por link (Qualquer pessoa). Quem obtiver o QR durante a janela de 10 minutos poderá entrar naquela sessão; não compartilhe a tela de pareamento.
- O serviço executa como o proprietário do Apps Script e usa apenas as propriedades do próprio projeto. Não conceda acesso de editor ao projeto para operadores.
- A fila aceita até 20 sessões simultâneas. Se uma sessão expirar, gere outro QR.
- Câmera e conexão exigem HTTPS e internet nos dois aparelhos.
- A voz continua sendo gerada pelo navegador e usa as vozes pt-BR disponíveis no aparelho.
