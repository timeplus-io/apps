# Hacker News Live Feed + RAG Q&A

Ingests Hacker News posts via the official Firebase API into Timeplus, embeds
every story with an OpenAI-compatible embeddings API, and answers natural-language
questions over the live corpus with vector search + an LLM — all in SQL.

## Pipeline

    get_hn_post (task, every 10s)
      └── hn_post (raw JSON stream)
            └── mv_hn_story_embedding  (MV: stories only → embed_text UDF)
                  └── hn_story  (id, title, text, url, by, score, time,
                                 embedding array(float32))

    Q&A: embed_text(question) → cosine_distance top-5 over table(hn_story)
         → context string → rag_answer(question, context) → answer

## Install

**Needs Python UDF support.** The ingest and the Q&A (`get_hn_posts_after_id_with_retry`, `embed_text`, `rag_answer`) is a Python UDF, so the manifest declares `features: [python]`, and `requires: [python]` for app servers 3.5.11 to 3.5.15. On an engine build without Python (the linux/arm64 Proton image, some enterprise builds, or `enable_python_udf` off) the app server refuses the package before it creates anything, and the console marks it "Python". See [Requirements](../../readme.md#requirements).

Requires a running Timeplus instance and an OpenAI-compatible API key.

    make build
    curl -X POST http://localhost:8000/default/api/v1beta2/apps/install \
      -F "file=@hacker-news.tpapp" \
      -F "config[llm_api_key]=sk-..."

## Config

| key | default | notes |
|---|---|---|
| `llm_api_key` | — (required) | API key for the OpenAI-compatible endpoint |
| `llm_base_url` | `https://api.openai.com/v1` | Any OpenAI-compatible endpoint works (Ollama / vLLM / LM Studio) |
| `embedding_model` | `text-embedding-3-small` | Embedding model for stories and questions |
| `chat_model` | `gpt-4o-mini` | Chat model that answers questions |
| `stream_ttl_days` | `7` | Retention for `hn_post` and `hn_story` |
| `task_schedule` | `10s` | How often the ingestion task runs (e.g. `10s`, `1m`, `5m`) |
| `task_timeout` | `30s` | Max runtime per task execution |
| `lookback` | `3` | Items to look back on the very first run |
| `fetch_limit` | `20` | Max new items per task run |
| `logstore_retention_bytes` | `107374182` | Logstore size (~100 MB) |
| `logstore_retention_ms` | `300000` | Logstore retention (5 min) |

Note on `llm_api_key`: it is marked `secret` (masked in the UI), but Python
UDFs bake config into their source, so the key is visible via
`SHOW CREATE FUNCTION` to users with that privilege. The named-collection
pattern used by `aws-cost` is external-stream-only — `CREATE FUNCTION` accepts
the `named_collection` setting but silently ignores it (verified on 3.3.1).
Prefer a low-privilege key, or a local endpoint (Ollama) where the key is a
dummy value.

## Ask a question in SQL

    WITH embed_text('What is happening with AI?') AS qvec,
    hits AS (
      SELECT title, url, by, score, left(text, 500) AS snippet,
             cosine_distance(embedding, qvec) AS dist
      FROM table(hn.hn_story)
      WHERE length(embedding) > 0
      ORDER BY dist ASC
      LIMIT 5
    )
    SELECT rag_answer('What is happening with AI?',
      array_string_concat(group_array(concat('Title: ', title, '\nBy: ', by,
        '\nURL: ', url, '\nText: ', snippet)), '\n---\n')) AS answer
    FROM hits;

Note: single quotes in the question must be escaped (`''`).

## Dashboard

The bundled dashboard has a question input wired to the RAG query, the
retrieved top-5 stories with similarity scores, and pipeline-health panels
(stories embedded, stories/hour, latest stories).

## Troubleshooting

- `SELECT * FROM system.python_packages` — `requests` must be `installed`.
- `embedded = 0` while `rows > 0` in `hn_story` → embeddings API failing
  (bad key / base URL); rows ingested during an outage stay unsearchable.
- `LLM error: …` in the answer → chat API failing; the error text is the body.
