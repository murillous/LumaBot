# transcribe

Transcrição de `voice` e `audio`: o comando `!transcribe`, o serviço `transcription` e a tool
`transcribe_audio`. Código em `src/plugins/transcribe/transcribe.ts`. Quando a Luma transcreve
para responder, o texto **não** vai ao chat.

## Comando

| Comando | O que faz |
| --- | --- |
| `!transcribe` (`!t`) | Transcreve o áudio da mensagem ou o da citada e responde `🎙️ "texto"`. Sem áudio, explica como usar |

Reage 🎙️ enquanto trabalha e ❌ se falha. Áudio sem fala responde que não entendeu ou que estava
vazio, sem o marcador `[áudio ...]` do modelo. Falha da IA responde uma frase curta e vai para o
log; a causa não vai ao chat. Prazo: 90 s.

## Tool da IA

| Tool | Argumentos | O que faz | Recusas (`error`) |
| --- | --- | --- | --- |
| `transcribe_audio` | — | Transcreve o áudio da mensagem ou da citada e devolve `text` **só ao modelo** | `no-audio`, `too-large`, `unavailable` |

## Serviço `transcription`

```ts
transcribe(media: Media, options?: { signal; by }): Promise<string>  // by: mensagem de quem pediu, conta no usage
```

É a única implementação, usada pelo comando e pela tool. Outros plugins transcrevem por ele, sem
editar este. Devolve o texto, ou `[áudio ininteligível]` / `[áudio sem conteúdo]`; lança
`AudioTooLargeError` (acima de `maxBytes`) e `AiUnavailableError`.

## Uso

Cada transcrição a pedido de alguém (comando, tool ou o `by` do serviço) vai para o
[`usage`](usage.md) com `action: transcribe`, `kind: audio`, e:

- `seconds`: a duração do áudio. O `Media` do kernel não traz a duração, então ela sai dos bytes
  do OGG/Opus (a nota de voz do WhatsApp). Outro formato (MP3, M4A) vai **sem** o campo, nunca com
  0.
- `cost`: o custo da IA em US$, pelo `aiMetrics.cost` (a tabela `prices` do
  [`ai-metrics`](ai-metrics.md#custo)). Sem o `ai-metrics` ou sem preço para o modelo que
  respondeu, vai sem o campo. O `generate` vai sem `actor`, então a transcrição não vira também
  uma linha `kind: reply`.

## Modelo da transcrição

Nem todo modelo tem entrada de áudio (o DeepSeek não tem). `models` troca a cadeia **só** para
transcrever (`generate({ models })`, ver [ai.md](ai.md#modelo-por-finalidade-models)):

```sh
BRIDGER_TRANSCRIBE__MODELS='[{"model":"google:gemini-2.5-flash"}]'
```

Com a chave do Gemini, a transcrição usa o Gemini e a Luma segue na cadeia principal. Item sem
provider é pulado; se nenhum atende, o comando responde o erro e a tool devolve `unavailable`.

## Config

| Campo | Padrão | Efeito |
| --- | --- | --- |
| `models` | `[]` | Cadeia só da transcrição. Vazio usa a principal |
| `maxBytes` | `15728640` | Áudio maior que isso nem vai ao modelo |

`messages`: `usage`, `failed`, `tooLarge`, `unintelligible`, `silent` (`{prefix}` é o prefixo do chat).
