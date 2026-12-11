# Quadrinhos IA

Vitrine pública de quadrinhos com leitor imersivo e painel de administração integrado ao Supabase. O deploy principal é Cloudflare Pages; as rotas de scraping e imagens usam Pages Functions.

## Publicar no Cloudflare Pages via GitHub

1. Envie esta pasta para um repositório GitHub.
2. No Cloudflare, crie um projeto Pages conectado ao repositório.
3. Configure o diretório raiz como raiz do projeto, deixe o comando de build vazio e use `.` como diretório de saída.
4. Faça o deploy. O Cloudflare detecta automaticamente as funções em `functions/api/`.

O site ficará disponível no domínio `*.pages.dev`. `functions/api/scrape.js` atende `/api/scrape`; `functions/api/scrape-page.js` atende `/api/scrape-page`; `functions/api/image-proxy.js` atende `/api/image-proxy`; `functions/api/translate-page.js` atende `/api/translate-page`. Os clientes usam caminhos relativos, sem URL de desenvolvimento fixa.

Para teste local opcional com Node.js 18 ou superior, sem dependências npm:

```powershell
node server.js
```

Então abra <http://localhost:3000>. Esse servidor é apenas uma alternativa local; não executa `scrape-page` nem `translate-page`. Para validar todas as funções, use o deploy Cloudflare Pages.

## Supabase configurado

As credenciais públicas (URL e chave `anon`) estão em [config.js](./config.js). O aplicativo usa estas tabelas existentes:

- Tabela `qia_series`
- Tabela `qia_quadrinhos`
- Tabela `qia_paginas`

O projeto não usa Supabase Storage nem altera o schema do banco. Crie previamente a tabela e as colunas abaixo no Supabase. Todas as imagens são referenciadas por URLs externas salvas em `capa_url` e `imagem_url`.

| Tabela | Colunas usadas |
| --- | --- |
| `qia_series` | `id`, `nome`, `categoria`, `sinopse`, `capa_url`, `status` |
| `qia_quadrinhos` | `id`, `titulo`, `serie`, `serie_id`, `ordem_episodio`, `categoria`, `sinopse`, `capa_url` |
| `qia_paginas` | `id`, `quadrinho_id`, `numero`, `imagem_url`, `texto_original`, `texto_traduzido` |

`serie_id` vincula cada episódio a `qia_series.id`; `serie` mantém uma cópia legível do nome para compatibilidade; `ordem_episodio` define a sequência. `categoria` pode guardar vários gêneros como texto separado por vírgulas. `qia_series.status` armazena `Em andamento` ou `Completo`. A tela de Séries do admin faz cadastro, edição e exclusão com desvinculação dos episódios, sem apagar quadrinhos.

Se `qia_series` já existir sem a coluna de status, adicione-a antes de publicar a atualização:

```sql
ALTER TABLE public.qia_series
ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'Em andamento'
CHECK (status IN ('Em andamento', 'Completo'));
```

Se as colunas existentes tiverem outros nomes, ajuste somente o objeto `columns` de `config.js`. A tabela de quadrinhos precisa fornecer `id`; a tabela de páginas precisa conter a chave estrangeira configurada em `page.comicId`. A aplicação lê os registros com `select('*')` para não depender de colunas opcionais adicionais. `created_at` é opcional.

Crie/convide a conta administrativa no Supabase Auth e entre em `/admin.html` no domínio publicado. O painel usa `signInWithPassword`. A chave `anon` não é segredo: configure políticas RLS nas três tabelas para exigir autenticação/autorização nas operações de escrita. O painel de login, sozinho, não substitui RLS. Para a vitrine pública, permita leitura pública das séries, quadrinhos e páginas que deseja publicar. As permissões e políticas não são alteradas por este projeto.

As imagens importadas por link são salvas como URLs originais e servidas ao navegador pelo proxy de imagem. O painel não oferece envio de arquivos locais nem faz upload de imagens. A exclusão remove as páginas relacionadas e então o registro do quadrinho.

## Funcionalidades

- Vitrine responsiva com busca, hero rotativo, episódios recentes, filtros por status/gênero, ordenação e Minha Lista guardada no navegador.
- Leitor fullscreen com navegação por setas, zoom, página única/rolagem contínua, auto-scroll, brilho ajustável, progresso de leitura, próximo episódio, legendas pt-BR e exportação PDF.
- Painel com autenticação Supabase, importação de página via URL, revisão/ordenação/remoção de imagens, adição manual de URLs, campos do quadrinho, tradução MyMemory, PDF local e publicação.
- Gestão de séries com status, cadastro/edição, sincronização do nome nos episódios e atalho para adicionar o próximo episódio.
- Importador de séries com seleção de capítulos, rascunhos individuais e publicação em lote; cada episódio é ligado por `serie_id`, mantém o nome em `serie` e recebe `ordem_episodio`.
- Vitrine lista as séries cadastradas e agrupa séries legadas, permite buscar por título/série e filtrar qualquer gênero/categoria. Os episódios são ordenados por `ordem_episodio`; o leitor oferece o próximo episódio ao terminar.
- Glossário de termos por série guardado localmente e enviado ao Gemini; páginas traduzidas registram o motor (`gemini` ou `ocr`) no JSON de `texto_traduzido`, sem exigir colunas novas.
- Editor visual para criar, reposicionar, redimensionar e revisar balões; reprocessamento seletivo de páginas OCR/sem motor e exportação do catálogo completo em JSON.
- Extração de imagens de maior resolução: links para páginas individuais são extraídos em grupos de no máximo três requisições simultâneas e a imagem principal é selecionada por metadados, conteúdo principal e dimensões informadas.
- Detecção/tradução de balões com Gemini e OCR Tesseract.js/MyMemory como fallback por página; páginas/capítulos marcados como pt-BR pulam a tradução.
- Imagens do leitor com pré-carregamento das próximas duas páginas, retry de falhas e cache de borda de 24 horas no proxy.
- Gerenciamento da biblioteca com leitura, PDF e exclusão.

O texto e as traduções detectadas são editáveis. O OCR gratuito usa Tesseract.js carregado por CDN e MyMemory para tradução; ambos dependem de serviços externos e estão sujeitos a limites e disponibilidade.

## Pages Functions

- `GET /api/scrape?url=https%3A%2F%2F...` retorna `type: "chapter"` com imagens/páginas ou `type: "series"` com `seriesTitle` e `chapters: [{ "title": "...", "url": "...", "coverUrl": "..." }]` quando detecta vários cards de capítulos na mesma origem.
- `GET /api/scrape-page?url=https%3A%2F%2F...` retorna `{ "title": "...", "image": "...", "images": [...] }` para a imagem principal de uma página individual.
- `GET /api/image-proxy?url=https%3A%2F%2F...&referer=https%3A%2F%2F...` devolve a imagem com `Access-Control-Allow-Origin: *`, `User-Agent` de navegador e `Referer` para contornar hotlink e permitir Canvas/PDF.
- `POST /api/translate-page` recebe a imagem (`imageData` Base64 ou `imageUrl`), `apiKey` e um `glossary` opcional; retorna `{ "balloons": [{ "box_2d": [ymin, xmin, ymax, xmax], "original": "...", "translated": "..." }] }`.

As funções aceitam apenas HTTP/HTTPS e portas padrão, rejeitam IPs literais privados/reservados e nomes locais, validam cada redirecionamento e limitam o tamanho das respostas. Isso reduz risco de SSRF, mas não substitui controles de acesso. Como essas rotas são públicas no Pages, use-as para importar apenas conteúdo próprio ou para o qual você tenha autorização.

A chave Gemini é inserida no painel e guardada no `localStorage` do navegador. Ela não é armazenada no GitHub nem em configuração pública; qualquer pessoa com acesso ao perfil/navegador pode, porém, inspecioná-la. Restrinja a chave no Google AI Studio e monitore seu uso. O botão Gemini exige a chave e exibe erros sem acionar OCR; o botão OCR usa Tesseract.js e MyMemory sem enviar nem usar a chave Gemini. Cada imagem enviada ao Gemini é limitada a 10 MB. Balões e o motor de tradução são salvos como JSON no campo `texto_traduzido`; leitores antigos que esperam texto simples devem usar uma versão atualizada do leitor. Os glossários são locais ao navegador e acompanham o backup JSON exportado por ele.

## Notas de compatibilidade

Tailwind CSS, Supabase JS e jsPDF são carregados por CDN, portanto a interface completa precisa de conexão à internet. Verifique no Supabase se nomes de tabelas/colunas e políticas RLS correspondem às configurações acima antes de publicar.
