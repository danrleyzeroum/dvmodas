# Quadrinhos IA

Vitrine pública de quadrinhos com leitor imersivo e painel de administração integrado ao Supabase. O deploy principal é Cloudflare Pages; as rotas de scraping e imagens usam Pages Functions.

## Publicar no Cloudflare Pages via GitHub

1. Envie esta pasta para um repositório GitHub.
2. No Cloudflare, crie um projeto Pages conectado ao repositório.
3. Configure o diretório raiz como raiz do projeto, deixe o comando de build vazio e use `.` como diretório de saída.
4. Faça o deploy. O Cloudflare detecta automaticamente as funções em `functions/api/`.

O site ficará disponível no domínio `*.pages.dev`. `functions/api/scrape.js` atende `/api/scrape`; `functions/api/image-proxy.js` atende `/api/image-proxy`. Os clientes usam caminhos relativos, sem URL de desenvolvimento fixa.

Para teste local opcional com Node.js 18 ou superior, sem dependências npm:

```powershell
node server.js
```

Então abra <http://localhost:3000>. Esse servidor é apenas uma alternativa local; o deploy no Cloudflare Pages não depende dele.

## Supabase configurado

As credenciais públicas (URL e chave `anon`) estão em [config.js](./config.js). O aplicativo usa somente:

- Tabela `qia_quadrinhos`
- Tabela `qia_paginas`
- Bucket Storage `quadrinhos-ia`

O código não cria, altera nem remove tabelas ou buckets. O formato de colunas esperado é:

| Tabela | Colunas usadas |
| --- | --- |
| `qia_quadrinhos` | `id`, `titulo`, `categoria`, `sinopse`, `capa_url` |
| `qia_paginas` | `id`, `quadrinho_id`, `numero`, `imagem_url`, `texto_original`, `texto_traduzido` |

Se as colunas existentes tiverem outros nomes, ajuste somente o objeto `columns` de `config.js`. A tabela de quadrinhos precisa fornecer `id`; a tabela de páginas precisa conter a chave estrangeira configurada em `page.comicId`. A aplicação lê os registros com `select('*')` para não depender de colunas opcionais adicionais. `created_at` é opcional.

Crie/convide a conta administrativa no Supabase Auth e entre em `/admin.html` no domínio publicado. O painel usa `signInWithPassword`. A chave `anon` não é segredo: configure políticas RLS nas duas tabelas e no bucket para exigir autenticação/autorização nas operações de escrita. O painel de login, sozinho, não substitui RLS. Para a vitrine pública, permita leitura pública somente dos registros/conteúdos que deseja publicar. As permissões e políticas não são alteradas por este projeto.

O bucket deve estar configurado como público para que as URLs públicas de capa e páginas sejam visíveis aos leitores. Upload e exclusão requerem políticas Storage apropriadas. A exclusão remove as páginas relacionadas e então o registro do quadrinho; não apaga objetos do bucket.

## Funcionalidades

- Vitrine responsiva com busca por título e filtro por categoria.
- Leitor fullscreen com navegação por setas, zoom, página única/rolagem, legendas pt-BR e exportação PDF.
- Painel com autenticação Supabase, importação de página via URL, revisão/ordenação/remoção de imagens, upload local, campos do quadrinho, tradução MyMemory, PDF local e publicação.
- Gerenciamento da biblioteca com leitura, PDF e exclusão.

O texto das páginas é editável; não há OCR automático. MyMemory é um serviço gratuito de terceiros, sujeito a limites e disponibilidade.

## Pages Functions

- `GET /api/scrape?url=https%3A%2F%2F...` retorna `{ "title": "...", "images": ["..."] }` em ordem de documento. Resolve URLs relativas, `srcset` e atributos comuns de carregamento tardio.
- `GET /api/image-proxy?url=https%3A%2F%2F...` devolve a imagem com `Access-Control-Allow-Origin: *`, usada para o Canvas/PDF.

As funções aceitam apenas HTTP/HTTPS e portas padrão, rejeitam IPs literais privados/reservados e nomes locais, validam cada redirecionamento e limitam o tamanho das respostas. Isso reduz risco de SSRF, mas não substitui controles de acesso. Como essas rotas são públicas no Pages, use-as para importar apenas conteúdo próprio ou para o qual você tenha autorização.

## Notas de compatibilidade

Tailwind CSS, Supabase JS e jsPDF são carregados por CDN, portanto a interface completa precisa de conexão à internet. Verifique no Supabase se nomes de tabelas/colunas, RLS e políticas do Storage correspondem às configurações acima antes de publicar.
