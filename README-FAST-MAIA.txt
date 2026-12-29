FAST MAIA — triagem de carga last mile
=====================================

ESTRUTURA
- index.html: entrada do PWA e marcação das telas.
- app.css: tema responsivo preto/rosa e componentes de operação.
- app-enhancements.css: abertura, transições e avisos de segurança.
- app.js: base local, importação, câmera, leitura HID, voz, rotas, backlog e histórico.
- manifest.webmanifest: nome, cores, ícones e abertura standalone.
- manifest-operacao.webmanifest: instalação separada que abre direto na bipagem.
- sw.js: cache do aplicativo para reabertura offline após a primeira visita.
- fast-maia.svg e fast-maia-192.png / fast-maia-512.png: ícones para instalação na tela inicial.
- Modelo-FAST-MAIA.xlsx: planilha de exemplo com quatro pedidos e cabeçalhos last mile.
- modelo-fast-maia.csv: exemplo CSV equivalente.
- FAST-MAIA.html: atalho para index.html, mantido para compatibilidade com o arquivo anterior.
- operacao.html: abre a interface simplificada de bipagem, sem menus administrativos.
- modelo-registro-bases.csv e modelo-rotas-compartilhadas.csv: modelos para catálogo compartilhado de bases e regras.

TESTE NO PC
1. Extraia/mantenha todos os arquivos juntos na mesma pasta.
2. Para importação, o arquivo index.html pode ser aberto diretamente. O leitor HID, a digitação, a base local, a voz e a importação CSV/XLSX funcionam no navegador.
3. Para testar a câmera localmente, abra um terminal na pasta e execute `python -m http.server 8000`. Visite `http://localhost:8000`. Localhost é uma origem segura para a câmera.
4. Em Leitor e triagem, escolha Chegada ou Saída, toque em “Focar leitor físico” e use um scanner configurado em modo HID/teclado com Enter ou Tab como sufixo. Também é possível digitar o código e tocar em Buscar.
5. Toque em “Ativar áudio” uma vez no aparelho para autorizar voz e som. Em Ajustes, escolha o retorno, a informação falada, voz pt-BR e velocidade.
6. A tela Base inicia com quatro pedidos de demonstração. Importar um CSV ou XLSX substitui a base atual pelo conteúdo do arquivo. Histórico exporta as bipagens para CSV.

PLANILHA E CAMPOS
- Coluna principal do código: `Número de pedido JMS` ou `codigo`.
- O sistema também reconhece nome, etiqueta, fala, Município de Destino, CEP destino, Nome do destinatário, Conteúdo do pacote, Bairro, Rua/Logradouro, Quantidade de volumes e Entregador.
- `etiqueta` é o texto visual (ex.: `ROTA CENTRO · M02 · N1`). `fala` é separado e pode ser mais natural (ex.: `Centro, módulo dois, nível um`).
- Se rua/bairro estiverem ausentes e houver CEP, o ViaCEP é consultado na primeira bipagem. O resultado é armazenado localmente e reutilizado.
- Rotas são regras nomeadas por bairro, cidade, CEP, rua, destinatário ou endereço. Cada rota pode definir cor, entregador e capacidade em volumes. A primeira regra correspondente vence.

GOOGLE SHEETS
1. No Google Sheets, use Arquivo > Compartilhar > Publicar na Web e publique a aba como CSV.
2. Cole a URL publicada em Base de pedidos, selecione a frequência e salve a conexão.
3. A sincronização substitui a base local enquanto a página está aberta e tem internet. A publicação precisa permitir leitura do CSV pelo navegador (CORS).
4. Sem internet, o app continua usando a última base e o cache local. Cada aparelho tem seu próprio armazenamento; a planilha publicada é a forma simples de distribuir atualizações.

CATÁLOGO COM VÁRIAS BASES
1. Crie um Google Sheets com uma aba `CADASTRO_BASES` usando `modelo-registro-bases.csv` como cabeçalho e exemplo.
2. Para cada base, publique como CSV uma aba de pedidos e uma aba de rotas. Use os cabeçalhos de `modelo-fast-maia.csv` e `modelo-rotas-compartilhadas.csv`.
3. Na tela Base de dados do app, cole a URL CSV publicada de `CADASTRO_BASES` e toque em Carregar catálogo.
4. Escolha a base e abra Administração ou Bipagem. “Copiar link da bipagem” gera o link direto para os operadores.
5. Altere os pedidos, rotas, nome, logo e URLs na planilha. O app consulta o catálogo e os dados da base novamente a cada minuto enquanto estiver aberto.

Os campos aceitos em `CADASTRO_BASES` são `id_base`, `nome_base`, `nome_aplicativo`, `logo_url`, `url_pedidos_csv`, `url_rotas_csv`, `ativa`, `modo_retorno`, `informacao_falada`, `voz_ptbr`, `velocidade`, `retorno_nao_encontrado` e `agrupamento_padrao`. Em rotas, `valores` pode usar ponto e vírgula entre os termos. Cada aparelho mantém cache offline separado por `id_base`.

PUBLICAÇÃO HTTPS GRATUITA — GITHUB PAGES
1. Crie um repositório no GitHub e envie todos os arquivos/pastas acima para a raiz do repositório.
2. Abra Settings > Pages. Em Build and deployment, escolha Deploy from a branch, selecione `main` e a pasta `/ (root)`, e salve.
3. Aguarde a publicação e abra `https://assistentevirtualmaia-bit.github.io/fast-maia/` no celular.
4. No Android/Chrome, abra o menu do navegador e escolha “Instalar app” ou “Adicionar à tela inicial”. No iPhone/Safari, use Compartilhar > Adicionar à Tela de Início.
5. A primeira abertura HTTPS instala o Service Worker. Depois disso o shell do app abre offline; CEP e Google Sheets precisam de rede para buscar dados novos.
6. Compartilhe `https://assistentevirtualmaia-bit.github.io/fast-maia/operacao.html` com a equipe para abrir diretamente a interface de bipagem.

LIMITES DE DISPOSITIVO
- A câmera usa BarcodeDetector nativo e lê QR Code, EAN-13, Code 128 e Code 39 quando o navegador oferece esses formatos. Chrome/Edge atual em HTTPS é a opção recomendada.
- Leitores Bluetooth são emparelhados nas configurações do próprio aparelho; o navegador recebe os códigos como teclado HID. O app não faz pareamento Bluetooth direto.
- A fala usa as vozes pt-BR instaladas no aparelho. A disponibilidade e naturalidade variam entre navegadores e sistemas.

BACKLOG E REBIPAGEM
- O menu Backlog lê `Status último bipe`, `Horário da última operação`, chegada à base destino, data prevista, `Nome do cliente de envio`, `Responsável pela entrega` e os três horários/motivos de falha de entrega.
- O gráfico separa 0–2 dias, 3, 4, 5, 6, 7, 8, 9, 10, mais de 10 dias e sem data. A retenção sem movimento vem da última operação; o tempo na base usa a chegada registrada.
- Filtre por período e campo de data, faixa de retenção, embarcador, entregador, motivo e ação. A busca inclui JMS, destinatário, endereço e conteúdo. A lista pode agrupar por retenção, chegada, previsão, embarcador, entregador, motivo, ação ou município, e pode ser exportada em CSV.
- “Preparar rebipagem” aceita leitor HID/teclado com Enter ou Tab. A tela mostra o último bipe e sugere base, entregador ou devolução para validação. “Próxima ocorrência” avança pela sequência filtrada para que o operador consulte e leia o JMS no sistema da transportadora. O FAST MAIA não registra nem altera o status do JMS; a bipagem e a movimentação oficial são feitas no sistema da transportadora.
- O detalhe selecionado mostra um QR gerado localmente com o número JMS somente em telas de computador. O QR fica oculto e não é gerado no layout móvel. Devoluções aparecem como sugestão e precisam de validação humana.
- Para conectar um celular como leitor remoto, use `fast-maia-apps-script.gs` como ponte temporária no Google Apps Script e informe a URL `/exec` em Configurações → Leitor remoto pelo Google. `Relay.html` não é necessário. Os pedidos continuam vindo da planilha Google configurada na tela Base. O passo a passo está em `README-LEITOR-REMOTO.txt`. O pareamento por QR dura 10 minutos e encaminha somente códigos JMS para o PC. A bipagem oficial continua no sistema da transportadora.

SEGURANÇA E DADOS
- O app estático não recebe dados em um servidor próprio. Pedidos, rotas, voz e histórico ficam no armazenamento local de cada navegador.
- ViaCEP recebe o CEP consultado. A planilha CSV publicada pelo Google é uma fonte de leitura; qualquer pessoa com o link pode acessar o conteúdo publicado.
- Para sincronizar múltiplas bases entre aparelhos com perfis administrativos, use um backend autenticado com permissões por base. Não coloque chave secreta ou senha no JavaScript público; credenciais administrativas precisam ficar no servidor.
- No modo de Google Sheets publicado, todas as pessoas com o link conseguem ler as abas publicadas. A administração global das bases e regras deve ser feita nas planilhas e a mudança chega aos operadores na próxima sincronização; não use publicação CSV para dados que precisem de controle de acesso.
- A tela Administração do app organiza e abre bases, mas o catálogo CSV é somente leitura. Quem tiver os links publicados pode ler dados de destinatários, endereços, CEPs e conteúdos. A publicação de dados reais é uma decisão explícita do responsável pela operação.
