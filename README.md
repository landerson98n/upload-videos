# OpenVid Upload Pipeline

Pipeline automatizado para ingerir vídeos do dataset [OpenVid-1M](https://huggingface.co/datasets/nkp37/OpenVid-1M), enriquecer metadados, estender clipes curtos, publicar no S3/CloudFront e indexar no PostgreSQL com embeddings OpenAI.

Repositório: [github.com/landerson98n/upload-videos](https://github.com/landerson98n/upload-videos)

## O que faz

1. **Download** — baixa zips `OpenVid_partN.zip` do Hugging Face (partes 0–128)
2. **Extração** — descompacta em `data/OpenVid_partN/` (inclui subpastas)
3. **Conversão** — normaliza áudio para AAC (`mp4a`) quando necessário
4. **Indexação** — registra arquivos locais no SQLite (`pipeline.db`)
5. **Metadados HF** — cruza filename com parquets do OpenVid (caption, scores, fps, etc.)
6. **Extensão** — clipes &lt; 10s são estendidos para 10s antes do upload (ffmpeg ou RIFE)
7. **Upload S3** — envia para bucket com prefixo configurável
8. **Embedding** — gera vetor via OpenAI (`text-embedding-3-small`)
9. **Insert PostgreSQL** — grava em `public.videos` com URL CloudFront

O modo **`server`** orquestra tudo: download paralelo de zips, pipeline por parte e limpeza automática de zip/pasta ao concluir cada parte.

## Fluxo

```
Hugging Face (zips + parquets)
        │
        ▼
  download / extract / convert
        │
        ▼
      index ──► SQLite (checkpoint + fila)
        │
        ▼
   hf metadata
        │
        ▼
  extend (ffmpeg | rife)
        │
        ▼
    upload S3 ──► CloudFront URL
        │
        ▼
  embed (OpenAI) ──► insert (PostgreSQL)
```

## Tecnologias

| Camada | Stack |
|--------|--------|
| Runtime | Node.js 18+ |
| Checkpoint / fila | SQLite ([better-sqlite3](https://github.com/WiseLibs/better-sqlite3)) |
| Armazenamento | AWS S3 + CloudFront |
| Banco final | PostgreSQL (ex.: Supabase) |
| Embeddings | OpenAI API |
| Metadados | Hugging Face (parquets + datasets-server) |
| Vídeo | ffmpeg / ffprobe |
| Extensão opcional | [RIFE ncnn-vulkan](https://github.com/nihui/rife-ncnn-vulkan) |
| Parquet local | [hyparquet](https://www.npmjs.com/package/hyparquet) |
| Container | Docker + docker compose (`linux/arm64`) |

## Pré-requisitos

### Local (macOS / Linux)

- Node.js ≥ 18
- ffmpeg e ffprobe no `PATH`
- unzip (ou 7z)
- Credenciais: AWS, PostgreSQL (`DATABASE_URL`), OpenAI

### Docker (Apple Silicon — M1/M2/M3)

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) com suporte a `linux/arm64`

## Instalação rápida

```bash
git clone git@github.com:landerson98n/upload-videos.git
cd upload-videos

cp .env.example .env
# Preencha AWS_*, DATABASE_URL, OPENAI_API_KEY, CLOUDFRONT_BASE_URL

npm install
```

## Configuração (`.env`)

Copie `.env.example` e ajuste:

| Variável | Descrição |
|----------|-----------|
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Credenciais S3 |
| `S3_BUCKET` / `S3_PREFIX` | Destino no S3 |
| `CLOUDFRONT_BASE_URL` | URL base dos vídeos publicados |
| `DATABASE_URL` | PostgreSQL (Supabase, etc.) |
| `OPENAI_API_KEY` | Embeddings |
| `OPENVID_PART_START` / `OPENVID_PART_END` | Intervalo de partes HF (ex.: `3` … `128`) |
| `EXTEND_METHOD` | `ffmpeg` (padrão, rápido) ou `rife` (melhor qualidade) |
| `EXTEND_CONCURRENCY` | Paralelismo na extensão de vídeo |
| `UPLOAD_CONCURRENCY` | Uploads S3 simultâneos |

Consulte `.env.example` para concorrência, SSL do Postgres, logs e opções RIFE.

## Uso

### Modo produção (recomendado)

Processa download + pipeline contínuo por parte OpenVid:

```bash
node pipeline.js server
```

Acompanhar progresso:

```bash
node pipeline.js status
```

### Comandos por fase

```bash
node pipeline.js download --part 3      # só baixa um zip
node pipeline.js extract --part 3       # só extrai
node pipeline.js index                  # indexa pastas OpenVid_part*
node pipeline.js hf                     # metadados Hugging Face
node pipeline.js upload                 # S3 + extensão
node pipeline.js embed                  # embeddings OpenAI
node pipeline.js insert                 # PostgreSQL
```

### Pastas já extraídas (sem download)

```bash
node pipeline.js local --dir ./data/OpenVid_part3 --batch-size 50
```

### Retry de erros

```bash
node pipeline.js retry --status error,missing_file --limit 500
```

### Reset (cuidado)

Apaga SQLite e opcionalmente PostgreSQL; útil para recomeçar de uma parte:

```bash
node pipeline.js reset --from-part 3 --yes
```

### Scripts npm

```bash
npm run server    # node pipeline.js server
npm run status
npm test          # testes unitários
npm run lint
```

## Docker (M3 Max / Apple Silicon)

Build e execução com persistência em `./docker-data/`:

```bash
cp .env.example .env
# editar credenciais

# 1) Baixar parquets HF (~1.5 GB) + RIFE opcional
docker compose --profile setup run --rm setup

# 2) Subir pipeline em background
docker compose up -d pipeline

# 3) Logs e status
docker compose logs -f pipeline
docker compose --profile cli run --rm cli status
```

Comandos avulsos no container:

```bash
docker compose run --rm pipeline node pipeline.js status
docker compose run --rm pipeline node pipeline.js retry --limit 100
```

### Volumes Docker

| Caminho no host | Conteúdo |
|-----------------|----------|
| `docker-data/pipeline.db` | Checkpoint SQLite |
| `docker-data/data/` | Zips e pastas `OpenVid_partN` |
| `docker-data/hf_cache/` | Parquets Hugging Face |
| `docker-data/.extend_cache/` | Cache de vídeos estendidos |

### Migrar progresso existente

Para continuar de onde parou em outra máquina:

```bash
mkdir -p docker-data
cp pipeline.db docker-data/
cp -R data hf_cache .extend_cache docker-data/   # o que existir
```

## Extensão de vídeos curtos

Clipes com duração menor que 10s são estendidos antes do upload.

| Método | Prós | Contras |
|--------|------|---------|
| `ffmpeg` (padrão) | Rápido, já na imagem Docker | Qualidade de interpolação inferior ao RIFE |
| `rife` | Melhor qualidade visual | Mais lento; binário separado (~400 MB) |

Variáveis relevantes: `EXTEND_ENABLED`, `EXTEND_CONCURRENCY`, `EXTEND_INTERPOLATE_FPS`, `EXTEND_ENCODE_PRESET`, `EXTEND_ENCODE_CRF`.

## Estrutura do projeto

```
├── pipeline.js           # CLI principal
├── rife-extend.js        # Extensão ffmpeg / RIFE
├── lib/
│   ├── orchestrator.js   # Modos run / local / server
│   ├── ingest.js         # Download e extração
│   ├── phases/           # index, hf, upload, embed, insert…
│   └── db.js             # SQLite checkpoint
├── scripts/
│   ├── docker-setup.sh   # Prefetch HF no container
│   └── install.sh        # Setup servidor Linux
├── docker-compose.yml
├── Dockerfile
└── test/
```

## O que não vai pro Git

Por design (`.gitignore`):

- `.env` — credenciais
- `pipeline.db` — estado local
- `data/`, `docker-data/` — zips e vídeos (dezenas de GB)
- `hf_cache/`, `.extend_cache/`, caches de conversão
- Binários RIFE em `extend-samples/tools/`

## Licença

Uso interno / projeto privado. Dataset OpenVid-1M sujeito aos termos do Hugging Face.
