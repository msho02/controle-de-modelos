# Extensão Instagram e Pinterest para o Controle de Modelos

Manda fotos e vídeos do Instagram e do Pinterest direto para o app, usando as mídias que a página já carregou.

## Instalar no Brave (Profile 1)

1. Abra o Brave no **Profile 1** (o perfil em que você já está logado no Instagram).
2. Digite `brave://extensions` na barra de endereço.
3. Ligue **Modo do desenvolvedor** (canto de cima à direita).
4. Toque em **Carregar sem compactação**.
5. Escolha a pasta `extensao-insta` deste projeto.

Depois de atualizar a pasta, volte em `brave://extensions`, toque em **Recarregar** na extensão e recarregue a aba do Instagram.

## Usar

Tudo vai para o app: fotos em **Criar › RealSnap › Do Instagram** e vídeos em **Vídeos originais**. Quando o Instagram fornecer a legenda, ela também fica salva com a mídia; ao mandar a foto direto para Stories, essa legenda acompanha o envio ao Telegram. Sem legenda capturada, o app mantém o texto automático atual. O **app Controle de Modelos precisa estar aberto**.

- **⬇ Baixar**: aparece no canto de cada post (feed, grade do perfil, post aberto em janela e página de post/reel). Toque e o post vai para o app. O botão mostra "No app ✓" ou "Já estava ✓".
- **Carrossel do Instagram**: ao tocar em Baixar, escolha entre mandar só a mídia que está aberta, só a capa (mídia 1) ou o carrossel inteiro. Na grade do perfil, a mídia atual é a capa.
- **Views nos Reels**: a extensão ajusta a própria contagem nativa quando o Instagram a quebra em várias linhas, sem substituir o visual do perfil por uma faixa nova.
- **Pinterest**: o botão Baixar aparece sobre pins com imagem ou vídeo direto disponível. Para fotos, a extensão tenta primeiro o arquivo original e depois as versões menores carregadas pela página.
- **⬇ Baixar este story**: aparece na tela de story. Em `instagram.com/stories/usuario/` (sem número) manda todos os stories atuais da pessoa.
- **⬇ Baixar do perfil**: botão no canto de baixo, à direita, que abre o painel para ordenar por curtidas/views e mandar vários de uma vez (passos abaixo).

## Painel do perfil

1. Deixe o **app Controle de Modelos aberto**.
2. No instagram.com, entre no perfil que quer (ex.: `instagram.com/usuario/`).
3. Toque no botão **⬇ Baixar do perfil** (canto de baixo, à direita).
4. **Role a página do perfil**: cada vez que o Instagram mostra mais posts, eles aparecem no painel (o painel diz quantos já foram carregados).
5. Ordene (mais curtidas, mais views, mais comentários, mais novos) e filtre (fotos, carrosséis, vídeos).
6. Toque nas miniaturas para marcar (ou **Marcar todos os visíveis**).
7. Escolha se os carrosséis devem mandar só a capa ou todas as mídias e toque em **Mandar N mídias para o app**.

Para um post ou reel só: toque em **⬇ Baixar** no próprio post. Se aparecer "Role um pouco e tente de novo", o Instagram ainda não mostrou esse post para a extensão: role a página um pouco e toque de novo.

## Como funciona (sem pedidos ao Instagram)

A extensão não percorre sites aleatórios. No Instagram, ela aproveita o que a página já carregou enquanto você navega e rola. Por isso, para ter mais posts no painel, é preciso rolar a página. As **views** só aparecem quando o Instagram as manda (na grade do perfil normalmente não vêm; aí a ordem "Mais views" não ajuda). No Pinterest, pins com vídeo em formatos de streaming que não entregam um arquivo direto podem não ser baixáveis pela extensão.
